import { describe, expect, it } from "vitest";
import { posix } from "node:path";
import { Workbook } from "exceljs";
import { zipSync, strToU8, unzipSync, strFromU8 } from "fflate";
import { PDFDocument } from "pdf-lib";
import { extractPdfText } from "@/server/ai/testgen/extract";
import { render } from "@/server/ai/agent/documents/store";
import { pdf } from "@/server/ai/agent/documents/pdf";
import { studentPage } from "@/server/ai/agent/documents/student-page";
import { slides } from "@/server/ai/agent/documents/slides";
import { word } from "@/server/ai/agent/documents/word";
import { fillWord, slideTable, workbook } from "@/server/ai/agent/documents/workbook";
import { arrange } from "@/server/ai/agent/documents/paper";
import { WorkResults } from "@/server/ai/agent/work";
import { fileRequest, fileSpec, resolveSpec, type Spec } from "@/server/ai/agent/documents/spec";
import { csv, xlsx } from "@/server/ai/agent/documents/sheets";

const names = ["प्रियंका शर्मा", "A very long student name ".repeat(6), " \u200B=1+1", "@SUM(1,1)"];
function records(n = 4) {
  const results = new WorkResults();
  results.add({ title: "Fee register", source: { tool: "query_data", args: { dataset: "fees" } }, basis: "December", asOf: "2026-12-28",
    columns: [{ key: "name", label: "Student", type: "text" }, { key: "fee", label: "Balance", type: "rupees" },
      { key: "date", label: "Due date", type: "date" }, { key: "rate", label: "Paid", type: "percent" }],
    rows: Array.from({ length: n }, (_, i) => ({ name: names[i] ?? "Student " + i, fee: i + 0.15, date: "2026-12-15", rate: 83.5 })) });
  return results;
}
const table = { type: "table", ref: "R1" } as const;
function checkParts(files: Record<string, Uint8Array>) {
  for (const [name, data] of Object.entries(files)) {
    if (name.endsWith(".xlsx")) checkParts(unzipSync(data));
    if (name === "[Content_Types].xml") {
      for (const [, path] of strFromU8(data).matchAll(/PartName="\/([^"]+)"/g)) expect(files[path], path).toBeDefined();
    } else if (name.endsWith(".rels")) {
      const base = posix.dirname(posix.dirname(name));
      for (const [, target] of strFromU8(data).matchAll(/Target="([^"]+)"/g)) {
        const path = posix.resolve("/", base, target).slice(1);
        expect(files[path], path).toBeDefined();
      }
    }
  }
}
const resolve = (blocks: Spec["blocks"], n?: number) => resolveSpec({ format: "pdf", title: "Fee report", blocks }, records(n), new Date(), async () => { throw Error(); });

describe("assistant documents", () => {
  it("sorts a chart by its only matching grouped measure and includes the remaining total", async () => {
    const results = new WorkResults();
    const r = results.add({ title: "Collections", basis: "", asOf: "2026-12-28", source: { tool: "query_data", args: { dataset: "payments" } },
      columns: [{ key: "batch", label: "Batch", type: "text" }, { key: "sum_net", label: "Sum net", type: "rupees" }],
      rows: [20, 40, 10, 30].map((sum_net, i) => ({ batch: "Group " + i, sum_net })) });
    const spec = fileSpec.parse({ title: "Receipts", format: "pdf", blocks: [{ type: "chart", ref: "R1", kind: "bar",
      label: "batch", values: ["net"], sort: { column: "net", direction: "asc" }, top: 2 }] });
    const build = () => resolveSpec(spec, results, new Date(), async () => { throw Error(); });
    const [chart] = (await build()).blocks;
    expect(chart.type === "chart" && chart.rows).toEqual([["Group 2", 10], ["Group 0", 20], ["Others", 70]]);
    expect(r.rows[0].sum_net).toBe(20);
    r.columns.push({ key: "avg_net", label: "Average net", type: "rupees" });
    await expect(build()).rejects.toThrow(/Choose a column/);
  });

  it("leaves writing space without inventing an exam result, comparison or fee", async () => {
    const person = { name: "Aditi", batch: "Morning", month: "2026-12", attendance: [], tests: [], topics: [], homework: [] };
    const blocks = studentPage(person);
    expect(JSON.stringify(blocks)).toContain("No results released");
    expect(JSON.stringify(blocks)).not.toMatch(/Homework|Fee account|instalment|Batch average|%/);
    expect((await pdf({ title: "Student report", date: "28 Dec 2026", studentPages: true, blocks })).parts).toBe(1);
    const test = studentPage({ ...person, tests: [{ test: "Quiz", score: 2, maximum: 8, batch_average: null }] });
    expect(test.find(b => b.type === "table")).toMatchObject({ rows: [["Quiz", "2 / 8", 25, null]] });
  });

  it("fits twelve released tests, recorded support and four comment lines on one student page", async () => {
    const person = { name: "Aditi", batch: "Morning", month: "2026-12",
      attendance: ["10", "11", "12"].map(m => ({ month: "2026-" + m, present: 12, absent: 8, late: 0, leave: 0, medical: 0 })),
      tests: Array.from({ length: 12 }, (_, i) => ({ test: "Practice test " + (i + 1), score: 2, maximum: 8, batch_average: 5.5 })),
      topics: ["Arithmetic", "Algebra"].map(topic => ({ subject: "Maths", topic, score: 1, maximum: 4 })),
      homework: [{ status: "done" }, { status: "overdue" }, { status: "pending" }] };
    expect(JSON.stringify(studentPage(person))).not.toContain("Fee account");
    const blocks = studentPage({ ...person, fees: { total: 12000, paid: 5000, balance: 7000, next_due: "2027-01-07" } });
    const result = await pdf({ title: "Progress", date: "28 Dec 2026", studentPages: true, blocks });
    expect(result.parts).toBe(1);
    const text = (await extractPdfText(result.bytes)).pages.join(" ");
    for (const label of ["Practice test 12", "68.8%", "Arithmetic", "Algebra", "1 handed in", "1 missed", "07 Jan 2027", "Teacher"])
      expect(text).toContain(label);
  });

  it("keeps answers with references and ordered scales fixed in all four sets", () => {
    for (const last of ["All of the above", "None of these", "Both A and B", "Only 1 and 3", "उपर्युक्त सभी", "इनमें से कोई नहीं", "40"]) {
      const options = ["10", "20", "30", last];
      for (const set of ["A", "B", "C", "D"] as const) {
        const [q] = arrange({ title: "Practice", durationMin: 10 }, [{ subjectName: "Maths", body: "Select", options,
          answer: { options: [3] }, marks: 100, negative: 0, explanation: "", type: "mcq_single" }],
        { type: "questions", test: "Practice", key_only: true, sets: [set] }).questions;
        expect(q.options).toEqual(options.map((o, i) => "ABCD"[i] + ". " + o));
        expect(q.answer).toBe("D");
      }
    }
  });

  it("accepts one figure, unrelated units, plain text, one row and forty rows without a chart quota", async () => {
    const figure = { label: "Collected", value: 3000, unit: "rupees" as const };
    const base = { title: "Updates", date: "28 Dec 2026" };
    for (const items of [[figure], [figure, { label: "Present", value: 84, unit: "percent" as const }]]) {
      const ppt = await slides({ ...base, blocks: [{ type: "stats", items }] });
      expect(ppt.parts).toBe(2);
      expect(strFromU8(unzipSync(ppt.bytes)["ppt/slides/slide2.xml"])).toContain("Collected");
    }
    expect((await slides({ ...base, blocks: [{ type: "paragraph", text: "Bring your notebooks." }] })).parts).toBe(2);
    for (const n of [1, 40]) {
      const ppt = await slides(await resolve([table], n));
      expect(ppt.parts).toBeGreaterThanOrEqual(n === 1 ? 2 : 5);
      if (n === 1) expect(ppt.parts).toBe(2);
    }
    await expect(slides({ ...base, blocks: [{ type: "heading", text: "Nothing else" }] })).rejects.toThrow();
  });

  it("matches a statistic label to its payment group and retains the grand total separately", async () => {
    const results = new WorkResults();
    results.add({ title: "Payments", source: { tool: "query_data", args: { dataset: "payments" } },
      basis: "Today", asOf: "2026-12-28", columns: [{ key: "mode", label: "Mode", type: "text" }, { key: "net", label: "Net", type: "rupees" }],
      rows: [{ mode: "cash", net: 2000 }, { mode: "upi", net: 1000 }] });
    const [block] = (await resolveSpec({ title: "Fees", format: "pptx", blocks: [{ type: "stats",
      items: ["Cash", "UPI", "Total", "Cheque"].map(label => ({ ref: "R1", label, measure: "sum:net" })) }] },
    results, new Date(), async () => { throw Error(); })).blocks;
    expect(block.type === "stats" && block.items.map(i => i.value)).toEqual([2000, 1000, 3000, 0]);
  });

  it("treats filled optional make_file fields as neutral without losing required values", async () => {
    const args = fileRequest.parse({ title: "Ledger", format: "pdf", formats: [], paper_size: "auto", heading_language: "auto",
      subtitle: "", extra_margin_mm: 0, one_page: false, landscape: false, half_page: false, address: false, blank: false,
      example: { file: 0, sheet: 0, header: 0, headings: [], fill: false, replace: false }, layout: "auto", slide_limit: 0,
      preset: "auto", batch: "", test: "", date: "", find_file: { title: "", date: "", from: "", to: "", refresh: false },
      edit: { batch: "", month: "", target: "", add_columns: [], remove_columns: [], sort_by: "", unpaid_only: false, descending: false },
      blocks: [{ type: "chart", ref: "R1", kind: "bar", label: "name", values: ["fee"], sort: { column: "", direction: "asc" }, top: 0 },
        { ...table, columns: [], caption: "", register_month: "", max_rank: 0, blank_columns: [], unpaid_only: false, sort_by: "", descending: false }] });
    expect([args.preset, args.batch, args.edit, args.find_file, args.example, args.slide_limit, args.layout].every(x => x === undefined)).toBe(true);
    expect((await resolve(args.blocks!)).blocks).toEqual((await resolve([
      { type: "chart", ref: "R1", kind: "bar", label: "name", values: ["fee"] }, table])).blocks);
    const question = fileRequest.parse({ blocks: [{ type: "questions", test: "Practice", batch: "", bank: {
      subject: "", batch: "", chapter: "", count: 0, negative: 0, marks: 0, minutes: 0, pattern: "auto", bilingual: false, sections: [] },
      sets: [], rough_work: false, omr_only: false, answer_sheet: false, key_only: false, with_answers: false }] }).blocks![0];
    expect(question.type === "questions" && !question.bank && !question.batch).toBe(true);
    expect(fileRequest.parse({ edit: {}, format: "xlsx" }).edit).toEqual({});
  });

  it.each([["pdf", false, "sum:sum_net"], ["xlsx", true, "sum:sum_net"], ["pdf", true, "sum:net"]] as const)(
    "keeps payment figures correct for %s, extra section %s, %s", async (format, extra, measure) => {
      const results = new WorkResults();
      results.add({ title: "Ledger", basis: "", asOf: "2026-12-28", source: { tool: "query_data", args: { dataset: "payments" } },
        columns: [{ key: "kind", label: "Kind", type: "text" }, { key: "mode", label: "Mode", type: "text" },
          { key: "sum_net", label: "Net", type: "rupees" }], rows: [
          { kind: "payment", mode: "cash", sum_net: 3000 }, { kind: "refund", mode: "cash", sum_net: -200 }] });
      const items: { label: string; ref: string; measure: string }[] = ["Gross receipts", "Refunds", "Net total", "Cheque"].map(label => ({ label, ref: "R1", measure }));
      for (const m of ["count", "avg:net", "min:net", "max:net"]) items.push({ label: "Cheque", ref: "R1", measure: m });
      const spec = fileSpec.parse({ title: "Ledger", format, blocks: [table, ...extra ? [{ type: "paragraph", text: "Daily sums" }] : [], { type: "stats", items }] });
      const doc = await resolveSpec(spec, results, new Date(), async () => { throw Error(); });
      const stats = doc.blocks.at(-1);
      expect(stats?.type === "stats" && stats.items.map(i => i.value)).toEqual([3000, 200, 2800, 0, 0, null, null, null]);
      expect((await render(doc, format)).bytes.length).toBeGreaterThan(100);
    });

  it("keeps each bilingual key aligned when both questions and options move", () => {
    const bank = { batch: "Morning", subject: "Maths", count: 25, bilingual: true };
    const items = Array.from({ length: bank.count }, (_, i) => ({
      body: "Add " + i + " and 2\n" + i + " और 2 जोड़ें", subjectName: "Maths", type: "mcq_single" as const,
      marks: 100, negative: 0, options: [i + 1, i, i + 2, i + 3].map(String), answer: { options: [2] }, explanation: "",
    }));
    const papers = (["A", "B", "C", "D"] as const).map(set =>
      arrange({ title: "Addition", durationMin: 25 }, items, { type: "questions", bank, sets: [set], key_only: true }));
    expect(new Set(papers.map(p => p.questions[0].stem)).size).toBe(4);
    const answers = new Map<number, Set<string>>();
    for (const paper of papers) {
      const seen = new Set<number>();
      for (const q of paper.questions) {
        const term = Number(/Add (\d+)/.exec(q.stem)![1]);
        seen.add(term);
        expect(q.hindi?.stem).toContain(term + " और 2");
        expect(q.hindi?.options).toEqual(q.options);
        expect(q.options).toContain(q.answer + ". " + (term + 2));
        if (!answers.has(term)) answers.set(term, new Set());
        answers.get(term)!.add(q.answer!);
      }
      expect(seen.size).toBe(25);
    }
    expect([...answers.values()].every(a => a.size === 4)).toBe(true);
  });

  it("extends a blank Excel row without dropping its cell style or row height", async () => {
    const book = new Workbook(), sheet = book.addWorksheet("Class");
    sheet.getCell("A1").value = "Learner name";
    sheet.getCell("A2").font = { bold: true };
    sheet.getRow(2).height = 23;
    const fill = workbook(Buffer.from(await book.xlsx.writeBuffer()).toString("base64"), "xl/worksheets/sheet1.xml");
    const result = fill.fill({ type: "table", title: "", basis: "", columns: [], rows: [["Anu"], ["Ram"]] }, 2);
    const copy = new Workbook();
    await copy.xlsx.load(new Uint8Array(result.bytes).buffer);
    expect(copy.worksheets[0].getRow(3).height).toBe(23);
    expect(copy.worksheets[0].getCell("A3").font.bold).toBe(true);
    expect(copy.worksheets[0].getCell("A3").value).toBe("Ram");
  });

  it("removes unused Excel strings and surplus rows when replacing populated records", async () => {
    const book = new Workbook(), sheet = book.addWorksheet("Class");
    sheet.addRows([["Student", "Paid"], ["Former learner", 450], ["Other learner", 90]]);
    sheet.getCell("A2").font = { bold: true };
    const original = Buffer.from(await book.xlsx.writeBuffer()).toString("base64");
    const grid = { type: "table" as const, title: "", basis: "", columns: [], rows: [["New learner", 0]] };
    const output = workbook(original, "xl/worksheets/sheet1.xml").fill(grid, 2, true);
    expect(strFromU8(unzipSync(output.bytes)["xl/sharedStrings.xml"])).not.toMatch(/Former learner|Other learner/);
    const copy = new Workbook();
    await copy.xlsx.load(new Uint8Array(output.bytes).buffer);
    const page = copy.worksheets[0];
    expect(page.rowCount).toBe(2);
    expect(page.getCell("A1").value).toBe("Student");
    expect(page.getCell("A2").font.bold).toBe(true);
    expect(page.getCell("A2").value).toBe("New learner");
    expect(page.getCell("B2").value).toBe(0);
  });

  it("keeps the slide frame and replaces split runs without leaving old names", () => {
    const path = "ppt/slides/slide1.xml";
    const original = '<a:tbl><a:tr><a:tc><a:t>Student</a:t></a:tc></a:tr>' +
      '<a:tr h="712000"><a:tc><a:t>Previous</a:t><a:t> pupil</a:t></a:tc></a:tr></a:tbl>';
    const slide = slideTable(Buffer.from(zipSync({ [path]: strToU8(original) })).toString("base64"));
    expect(slide.headings).toEqual(["Student"]);
    const grid = { type: "table" as const, title: "", basis: "", columns: [], rows: [["A & B"]] };
    const xml = strFromU8(unzipSync(slide.fill(grid).bytes)[path]);
    expect(xml).toContain('h="712000"');
    expect(xml).toContain("A &amp; B");
    expect(xml).not.toMatch(/Previous|pupil/);
    expect(() => slide.fill({ ...grid, rows: [] })).toThrow(/each new record/);
  });

  it("clones a styled blank Word row, escapes data and preserves surrounding text", () => {
    const template = (v: string) => Buffer.from(zipSync({ "word/document.xml": strToU8(
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Learner name</w:t></w:r></w:p></w:tc></w:tr>' +
      '<w:tr><w:tc><w:tcPr><w:shd w:fill="DAEFE0"/></w:tcPr><w:p>' + v + '</w:p></w:tc></w:tr></w:tbl><w:p>Signature</w:p>') })).toString("base64");
    const grid = { type: "table" as const, title: "", basis: "", columns: [], rows: [["A & B"], ["C < D"]] };
    const xml = strFromU8(unzipSync(fillWord(template(""), 0, 1, grid).bytes)["word/document.xml"]);
    expect(xml.match(/DAEFE0/g)).toHaveLength(2);
    expect(xml).toContain("A &amp; B");
    expect(xml).toContain("C &lt; D");
    expect(xml).toContain("Signature");
    const replaced = fillWord(template("<w:r><w:t>Old</w:t><w:t>Name</w:t></w:r>"), 0, 1, grid, true);
    const fresh = strFromU8(unzipSync(replaced.bytes)["word/document.xml"]);
    expect(fresh).not.toMatch(/Old|Name/);
    expect(fresh).toContain("C &lt; D");
    expect(() => fillWord(template("<w:r><w:t>Keep</w:t></w:r>"), 0, 1, grid)).toThrow(/contains text/);
  });

  it("measures one-page PDFs and refuses to shrink a long list to a single sheet", async () => {
    const doc = { ...await resolve([table]), onePage: true, paperSize: "legal" as const, marginMm: 5 };
    const file = await render(doc, "pdf");
    expect(file.parts).toBe(1);
    expect((await PDFDocument.load(file.bytes)).getPage(0).getHeight()).toBe(1008);
    const long = { ...await resolve([table], 200), onePage: true };
    await expect(render(long, "pdf")).rejects.toThrow(/pages/);
    await expect(render(long, "xlsx")).rejects.toThrow(/60 rows/);
  });
  it("typesets only exam questions and keeps ordinary fractions and dates literal", async () => {
    const doc = { title: "Report", date: "28 Dec 2026", blocks: [{ type: "paragraph" as const, text: "7/22 on 26/01/2027" }] };
    expect((await extractPdfText((await pdf(doc)).bytes)).pages.join(" ")).toContain("7/22 on 26/01/2027");
    for (const [result, part] of [[await word(doc), "word/document.xml"], [await slides(doc), "ppt/slides/slide2.xml"]] as const) {
      expect(strFromU8(unzipSync(result.bytes)[part])).toContain("7/22 on 26/01/2027");
    }
    const paper = { ...doc, blocks: [{ type: "paper" as const, title: "Practice", minutes: 5, marks: 1, penalty: "No negative marking.",
      questions: [{ section: "Maths", stem: "a^2 + b^2 = c^2. Find x^12, sqrt(144) and 3/4 of ₹640.", options: [] }] }] };
    const print = (await extractPdfText((await pdf(paper)).bytes)).pages.join(" ");
    expect(print).not.toMatch(/\^|sqrt|Gaurav Classes/);
    const xml = strFromU8(unzipSync((await word(paper)).bytes)["word/document.xml"]);
    for (const expected of ["a²", "x¹²", "√144", "³⁄₄", "₹640"]) expect(xml).toContain(expected);
  });
  it("prints eight different ID cards per full sheet without losing the last student", async () => {
    const results = new WorkResults();
    results.add({ title: "Roster", source: { tool: "query_data", args: { dataset: "enrolments" } }, asOf: "", basis: "",
      columns: ["student", "batch"].map(key => ({ key, type: "text", label: key })),
      rows: Array.from({ length: 9 }, (_, i) => ({ student: "Learner " + (i + 1), batch: "Morning" })) });
    const doc = await resolveSpec({ title: "Morning ID cards", format: "pdf", blocks: [{ type: "table", ref: "R1" }] },
      results, new Date(), async () => { throw Error(); });
    const { pages } = await extractPdfText((await pdf(doc)).bytes);
    expect(pages).toHaveLength(2);
    expect(pages[0].match(/Learner/g)).toHaveLength(8);
    expect(pages[1]).toContain("Learner 9");
  });

  it("repeats the roster for each half of a blank leap-month register", async () => {
    const results = new WorkResults();
    results.add({ title: "Roster", source: { tool: "query_data", args: { dataset: "students" } }, asOf: "2026-12-28", basis: "",
      columns: [{ key: "student", type: "text", label: "Student" }], rows: [{ student: "Asha" }] });
    const doc = await resolveSpec({ title: "February", format: "pdf", blocks: [{ ...table, register_month: "2028-02" },
      { type: "signatures", labels: ["Teacher"] }] }, results, new Date(), async () => { throw Error(); });
    expect(doc.landscape).toBe(true);
    expect(doc.blocks.map(b => b.type)).toEqual(["table", "page_break", "table", "paragraph"]);
    expect(doc.blocks[2]).toMatchObject({ register: true, rows: [["Asha", ...Array(13).fill("")]] });
  });
  it("keeps every tied winner and excludes the rest from a top-three file", async () => {
    const results = new WorkResults();
    results.add({ title: "Results", source: { tool: "query_data", args: {} }, asOf: "2026-12-28", basis: "",
      columns: [{ key: "rank", type: "number", label: "Rank" }], rows: [1, 2, 3, 3, 5].map(rank => ({ rank })) });
    const doc = await resolveSpec({ title: "Winners", format: "pdf", blocks: [{ ...table, max_rank: 3 }] },
      results, new Date(), async () => { throw Error(); });
    expect(doc.blocks[0]).toMatchObject({ rows: [[1], [2], [3], [3]] });
  });
  it("prints one certificate per record, two receipt copies, and refuses an unrequested blank timetable", async () => {
    const results = records(2);
    const make = (title: string, blocks: Spec["blocks"]) => resolveSpec({ format: "docx", title, blocks }, results, new Date(), async () => { throw Error(); });
    const awards = await make("Certificate of completion", [{ ...table, columns: ["name"] }, { type: "fields", labels: ["Course"], values: ["Maths"] }]);
    expect(awards.print?.pages).toHaveLength(2);
    expect((await pdf(awards)).parts).toBe(2);
    const xml = strFromU8(unzipSync((await word(awards)).bytes)["word/document.xml"]);
    expect(xml).toContain("This is to certify that");
    expect(xml).toContain("Maths");
    const blank = { type: "blank_table" as const, caption: "Details", columns: ["Date", "Amount"], rows: 2 };
    const form = await make("Admission form", [{ type: "fields", labels: ["Name"] },
      { type: "signatures", labels: ["Student", "Guardian", "Authorised officer"] }]);
    expect(form.print?.pages[0].at(-1)?.values).toEqual(["Student", "Guardian", "Authorised officer"]);
    const receipt = await make("Fee receipt", [blank]);
    const copies = strFromU8(unzipSync((await word(receipt)).bytes)["word/document.xml"]);
    expect(copies).toContain("Centre copy");
    expect(copies).toContain("Student copy");
    expect(copies).not.toContain("Blank fields to fill in");
    await expect(make("Weekly timetable", [blank])).rejects.toThrow(/Read timetable/);
  });
  it("keeps write-in cells blank in the workbook and flags the fields for staff", async () => {
    const doc = await resolve([{ ...table, columns: ["name"], blank_columns: ["Book", "Date", "Signature"] }]);
    const book = new Workbook();
    await book.xlsx.load(Uint8Array.from((await xlsx(doc)).bytes).buffer);
    const sheet = book.worksheets[0];
    expect(sheet.getCell("A2").text).toContain("Blank fields to fill in");
    expect(sheet.getCell("D3").text).toBe("Signature");
    for (const key of ["B4", "C4", "D4"]) expect(sheet.getCell(key).text).toBe("");
  });
  it("sorts the filtered balance without changing the original records", async () => {
    const results = records(3);
    const r = results.all()[0];
    r.columns[1].key = "balance";
    r.rows.forEach((row, i) => { row.balance = [9, 0, 100][i]; });
    const g = (await resolveSpec({ title: "Fees", format: "xlsx", blocks: [{ ...table, columns: ["balance"],
      sort_by: "amount", unpaid_only: true, descending: true }] }, results, new Date(), async () => { throw Error(); })).blocks[0];
    expect(g).toMatchObject({ rows: [[100], [9]] });
    expect(r.rows.map(row => row.balance)).toEqual([9, 0, 100]);
  });
  it("combines a person's section references while keeping other people out", async () => {
    const results = new WorkResults();
    for (const [name, section] of [["one", "Profile"], ["two", "Profile"], ["one", "Batches"]]) {
      results.add({ ...records().all()[0], rows: [{ name }], title: section + " " + name, source: { tool: "person_report", args: { name, kind: "student", table: section } } });
    }
    const doc = await resolveSpec({ format: "pdf", title: "Progress", blocks: [{ type: "person_report", ref: "R3" }] },
      results, new Date(), async () => { throw Error(); });
    expect(doc.blocks).toMatchObject([{ title: "Profile", rows: [["one", null, null, null]] }, { title: "Batches", rows: [["one", null, null, null]] }]);
  });
  it("uses only registered rows, typed aggregates and selected columns", async () => {
    await expect(resolve([{ type: "stats", items: [{ label: "Rate", ref: "R1", measure: "avg:rate" }] }])).rejects.toThrow(/underlying counts/);
    expect((await resolve([{ type: "chart", ref: "R1", label: "name", values: ["fee"], kind: "bar" }], 2)).blocks[0].type).toBe("table");
    expect(fileSpec.safeParse({ title: "T", format: "pdf", blocks: [{ ...table, rows: [[999]] }] }).success).toBe(false);
    await expect(resolve([{ ...table, ref: "R3" }])).rejects.toThrow(/again/);
    await expect(resolve([{ ...table, columns: ["wrong"] }])).rejects.toThrow(/Choose a column from/);
    await expect(resolve([{ type: "chart", ref: "R1", label: "name", values: ["fee", "rate"], kind: "bar" }])).rejects.toThrow(/one unit/);
    const doc = await resolve([{ type: "stats", items: [{ label: "Due", ref: "R1", measure: "sum:fee" }] }, { ...table, columns: ["fee"] }]);
    expect(doc.blocks[0]).toMatchObject({ items: [{ value: 6.6, unit: "rupees" }] });
    expect(doc.blocks[1]).toMatchObject({ rows: [[0.15], [1.15], [2.15], [3.15]] });
  });
  it("keeps all 200 rows, native values and formulas, neutralises text in CSV and XLSX", async () => {
    const doc = await resolve([table, { ...table, caption: "Again" }], 200);
    expect(csv(doc).bytes.toString()).toContain("\"' \u200B=1+1\"");
    const book = new Workbook();
    await book.xlsx.load(new Uint8Array((await xlsx(doc)).bytes).buffer);
    expect(book.worksheets).toHaveLength(2);
    const sheet = book.worksheets[0];
    expect(sheet.views[0]).toMatchObject({ state: "frozen", ySplit: 3 });
    expect(sheet.autoFilter).toBe("A3:D203");
    for (const [i, r] of records(200).all()[0].rows.entries()) {
      expect(sheet.getCell("A" + (4 + i)).value).toBe(r.name);
      expect(sheet.getCell("B" + (4 + i)).value).toBe(r.fee);
    }
    expect(sheet.getCell("B4").numFmt).toContain("₹");
    expect(sheet.getCell("C4").value).toEqual(new Date("2026-12-15"));
    expect(sheet.getCell("D4").value).toBe(0.835);
    expect(sheet.getCell("B204").formula).toBe("SUBTOTAL(109,B4:B203)");
    expect(sheet.getCell("B204").result).toBeCloseTo(19930);
  });
  it("shows empty data without a false total", async () => {
    const book = new Workbook();
    await book.xlsx.load(new Uint8Array((await xlsx(await resolve([table], 0))).bytes).buffer);
    expect(book.worksheets[0].getCell("A4").value).toBe("No matching records.");
    expect(book.worksheets[0].rowCount).toBe(4);
  });
  it("repeats the PDF header, keeps amounts on the right pages and turns wide tables landscape", async () => {
    const doc = await resolve([table], 200);
    const out = await pdf(doc);
    const { pages } = await extractPdfText(out.bytes);
    expect(pages.length).toBeGreaterThan(4);
    for (const [i, page] of pages.entries()) {
      expect(page).toContain("Balance");
      expect(page).toContain("Page " + (i + 1) + " of " + pages.length);
    }
    expect(pages.join(" ").match(/₹[\d,.]+/g)).toEqual(Array.from({ length: 200 }, (_, i) => "₹" + i + ".15"));
    const wide = await resolve([{ ...table, columns: ["name", "fee", "date", "rate", "fee", "date", "rate"] }]);
    const { width, height } = (await PDFDocument.load((await pdf(wide)).bytes)).getPage(0).getSize();
    expect(width).toBeGreaterThan(height);
  });
  it("keeps Word tables editable and splits all 200 records across native slides", async () => {
    const doc = await resolve([table], 200);
    const files = unzipSync((await word(doc)).bytes);
    const body = strFromU8(files["word/document.xml"]);
    expect(body).toContain(names[0]);
    expect(body.match(/<w:tr>/g)).toHaveLength(201);
    expect(body).toContain("₹199.15");
    expect(files["word/header1.xml"]).toBeDefined();
    expect(files["word/footer1.xml"]).toBeDefined();
    const deck = unzipSync((await slides(doc)).bytes);
    const pages = Object.keys(deck).filter(k => /^ppt\/slides\/slide\d+\.xml$/.test(k)).map(k => strFromU8(deck[k]));
    expect(pages.length).toBeGreaterThan(10);
    const tables = pages.filter(p => p.includes("<a:tbl>"));
    expect(tables).toHaveLength(pages.length - 3);
    expect(pages.filter(p => p.includes("<c:chart"))).toHaveLength(2);
    expect(Object.keys(deck).filter(k => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(k)).every(k => strFromU8(deck[k]).includes("Source"))).toBe(true);
    expect(tables.join("").match(/₹\d+\.15/g)).toHaveLength(200);
  });
  it("uses bars for comparisons, keeps lines for dates and never averages branch percentages", async () => {
    const line = { type: "chart" as const, kind: "line" as const, ref: "R1", label: "name", values: ["rate"] };
    const doc = await resolve([line]);
    expect(doc.blocks[0]).toMatchObject({ kind: "bar" });
    expect((await resolve([{ ...line, label: "date" }])).blocks[0]).toMatchObject({ kind: "line" });
    const deck = unzipSync((await slides(doc)).bytes);
    expect(strFromU8(deck["ppt/slides/slide2.xml"])).not.toContain("Mean of values");
    expect(strFromU8(deck[Object.keys(deck).find(k => /^ppt\/charts\/chart\d+\.xml$/.test(k))!])).toContain("c:barChart");
  });
  it("limits a ranked export after sorting and treats an empty top as all rows", async () => {
    const args = fileSpec.parse({ title: "Balances", format: "xlsx", blocks: [{ ...table, top: 0 }] });
    const [top, all] = (await resolve([{ ...table, top: 2, sort_by: "fee", descending: true }, ...args.blocks])).blocks;
    if (top.type !== "table" || all.type !== "table") throw Error();
    expect(top.rows.map(row => row[1])).toEqual([3.15, 2.15]);
    expect(all.rows).toHaveLength(4);
  });

  it("keeps an explicit title slide separate from both lesson topics", async () => {
    const title = "The water cycle";
    const doc = await resolveSpec({ title, subtitle: "Science", format: "pptx", blocks: [
      { type: "heading", text: title }, { type: "paragraph", text: "Water moves through nature" },
      { type: "heading", text: "Evaporation" }, { type: "paragraph", text: "Liquid water becomes vapour." },
      { type: "heading", text: "Rainfall" }, { type: "paragraph", text: "Drops fall from clouds." },
    ] }, records(), new Date(), async () => { throw Error(); });
    const files = unzipSync((await slides({ ...doc, slideLimit: 3 })).bytes);
    for (const [i, label] of ["Water moves through nature", "Evaporation", "Rainfall"].entries()) {
      const xml = strFromU8(files["ppt/slides/slide" + (i + 1) + ".xml"]);
      expect(xml).toContain(label);
      expect(Math.min(...Array.from(xml.matchAll(/ sz="(\d+)"/g), m => +m[1]))).toBeGreaterThanOrEqual(1800);
    }
  });

  it("keeps the final line of dense two-slide text at reading size", async () => {
    const body = Array.from({ length: 11 }, (_, i) => "Line " + (i + 1) + " for parents").join("\n\n");
    const deck = await slides({ title: "Reminder", date: "", slideLimit: 2, blocks: [{ type: "paragraph", text: body }] });
    expect(deck.parts).toBe(2);
    const xml = strFromU8(unzipSync(deck.bytes)["ppt/slides/slide2.xml"]);
    expect(xml).toContain("Line 11 for parents");
    expect(xml).not.toContain("<a:t></a:t>");
    expect(xml).toContain('spcPts val="300"');
  });

  it("keeps all twelve long category names in PDF, Excel and a single chart slide", async () => {
    const results = records(12);
    const labels = results.get("R1")!.rows.map((row, i) => row.name = "Morning Foundation Class " + (101 + i));
    const doc = await resolveSpec({ format: "pdf", title: "Classes", blocks: [
      { type: "chart", ref: "R1", kind: "bar", label: "name", values: ["fee"], top: 12 },
    ] }, results, new Date(), async () => { throw Error(); });
    const printed = (await extractPdfText((await pdf(doc)).bytes)).pages.join(" ").replace(/\s/g, "");
    const deck = await slides({ ...doc, slideLimit: 2 });
    const files = unzipSync(deck.bytes);
    const charts = Object.keys(files).filter(k => /^ppt\/charts\/chart\d+\.xml$/.test(k));
    expect(charts).toHaveLength(1);
    const chart = strFromU8(files[charts[0]]);
    const excel = strFromU8(unzipSync((await xlsx(doc)).bytes)["xl/charts/chart1.xml"]);
    for (const name of labels) {
      expect(printed).toContain(name.replace(/\s/g, ""));
      expect(chart).toContain(name);
      expect(excel).toContain(name);
    }
  });

  it("requires enough figures for comparisons and preserves sources on both charts", async () => {
    const doc = await resolve([{ type: "chart", ref: "R1", kind: "bar", label: "name", values: ["fee"] }]);
    const files = unzipSync((await slides(doc)).bytes);
    for (const n of [2, 3]) {
      expect(strFromU8(files["ppt/slides/slide" + n + ".xml"])).toContain("<c:chart");
      expect(strFromU8(files["ppt/notesSlides/notesSlide" + n + ".xml"])).toContain("December");
    }
    expect((await slides({ ...doc, slideLimit: 2 })).parts).toBe(2);
  });
  it("embeds chart values with an editable workbook", async () => {
    const doc = await resolve([{ type: "chart", ref: "R1", kind: "bar", label: "name", values: ["fee"] }]);
    const deck = unzipSync((await slides(doc)).bytes);
    const chart = strFromU8(deck[Object.keys(deck).find(k => /^ppt\/charts\/chart\d+\.xml$/.test(k))!]);
    for (const r of records().all()[0].rows) expect(chart).toContain("<c:v>" + r.fee + "</c:v>");
    expect(Object.keys(deck).some(k => k.startsWith("ppt/embeddings/") && k.endsWith(".xlsx"))).toBe(true);
    const excel = unzipSync((await xlsx(doc)).bytes);
    expect(strFromU8(excel["xl/worksheets/sheet1.xml"])).toContain("rIdDrawing");
    expect(strFromU8(excel["xl/charts/chart1.xml"])).toContain("'1 Fee register'!$B$4:$B$7");
    expect(strFromU8(excel["xl/charts/chart1.xml"])).toContain("3.15");
    const writer = unzipSync((await word(doc)).bytes);
    for (const parts of [excel, writer, deck]) checkParts(parts);
    expect(strFromU8(writer["word/document.xml"])).toContain("<c:chart ");
    expect(strFromU8(writer["word/charts/chart1.xml"])).toContain("externalData");
    expect(unzipSync(writer["word/embeddings/data1.xlsx"])["xl/worksheets/sheet1.xml"]).toBeDefined();
  });
  it("flows a passage longer than a page in full width without losing the options", async () => {
    const body = "Start passage. " + "Read this example carefully and compare the two quantities. ".repeat(200) + "End passage.";
    const paper = arrange({ title: "Reading", durationMin: 45 }, [{ body, subjectName: "English", type: "mcq_single",
      options: ["First option", "Second option", "Third option", "Last option"], answer: { options: [0] }, explanation: "PRIVATE", marks: 100, negative: 0 }],
      { type: "questions", test: "Reading" });
    const doc = { title: "Paper", date: "28 Dec 2026", blocks: [paper] };
    const { pages } = await extractPdfText((await pdf(doc)).bytes);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.join(" ")).toContain("Last option");
    const xml = strFromU8(unzipSync((await word(doc)).bytes)["word/document.xml"]);
    expect(xml).toContain("End passage.");
    expect(xml).not.toMatch(/PRIVATE|<w:tbl>/);
  });
  it("keeps every answer out of question papers and matches three independently generated keys", async () => {
    const snapshots = Array.from({ length: 12 }, (_, i) => ({ subjectName: "Maths", type: i < 9 ? "mcq_single" as const : "numeric" as const,
      body: "Item " + i, options: ["red", "blue", "orange", "green"], answer: i < 9 ? { options: [i % 4] } : { value: i },
      explanation: "SECRET-" + i, marks: 200, negative: 50 }));
    const test = { title: "Test", durationMin: 45 };
    const spec: Spec = { title: "Test", format: "pdf", blocks: [{ type: "questions", test: "Test", with_answers: true, answer_sheet: true, sets: ["A", "B", "C"] }] };
    const make = (format: Spec["format"]) => resolveSpec({ ...spec, format }, new WorkResults(), new Date(), async b => arrange(test, snapshots, b));
    const doc = await make("pdf");
    const papers = doc.blocks.filter(b => b.type === "paper");
    expect(new Set(papers.map(p => p.questions[0].stem)).size).toBe(3);
    expect(new Set(papers.map(p => p.questions[9].stem)).size).toBe(3);
    for (const p of papers.slice(1)) {
      const ids = p.questions.slice(0, 9).map(q => Number(/Item (\d+)/.exec(q.stem)![1]));
      expect(ids.some((id, i) => id !== (ids[0] + i) % 9)).toBe(true);
    }
    for (const [index, p] of papers.entries()) {
      const key = arrange(test, snapshots, { type: "questions", test: "Test", sets: [(["A","B","C"] as const)[index]], key_only: true });
      expect(p.questions).toHaveLength(12);
      p.questions.forEach((q, i) => {
        expect(q.solution).toBeUndefined();
        expect(key.questions[i].solution?.split("\n")[1]).toBe("SECRET-" + /Item (\d+)/.exec(q.stem)![1]);
      });
    }
    const pages = (await extractPdfText((await pdf(doc)).bytes)).pages.join(" ");
    expect(pages).not.toMatch(/SECRET|Answer key/);
    expect(pages).toContain("Invigilator");
    const writer = unzipSync((await word(await make("docx"))).bytes);
    for (const part of Object.values(writer)) expect(strFromU8(part)).not.toMatch(/SECRET|Answer key/);
    for (const f of ["xlsx","csv","pptx"] as const) await expect(make(f)).rejects.toThrow(/PDF or Word/);
  });
});
