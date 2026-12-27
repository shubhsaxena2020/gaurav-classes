import { describe, expect, it } from "vitest";
import { Workbook } from "exceljs";
import { unzipSync, strFromU8 } from "fflate";
import { PDFDocument } from "pdf-lib";
import { extractPdfText } from "@/server/ai/testgen/extract";
import { pdf } from "@/server/ai/agent/documents/pdf";
import { slides } from "@/server/ai/agent/documents/slides";
import { word } from "@/server/ai/agent/documents/word";
import { WorkResults } from "@/server/ai/agent/work";
import { fileSpec, resolveSpec, type Spec } from "@/server/ai/agent/documents/spec";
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
const resolve = (blocks: Spec["blocks"], n?: number) => resolveSpec({ format: "pdf", title: "Fee report", blocks }, records(n), new Date(), async () => { throw Error(); });

describe("assistant documents", () => {
  it("combines a person's section references while keeping other people out", async () => {
    const results = new WorkResults();
    for (const [name, section] of [["one", "Profile"], ["two", "Profile"], ["one", "Batches"]]) {
      results.add({ ...records().all()[0], title: section + " " + name, source: { tool: "person_report", args: { name, kind: "student", table: section } } });
    }
    const doc = await resolveSpec({ format: "pdf", title: "Progress", blocks: [{ type: "person_report", ref: "R3" }] },
      results, new Date(), async () => { throw Error(); });
    expect(doc.blocks).toMatchObject([{ title: "Profile one" }, { title: "Batches one" }]);
  });
  it("uses only registered rows, typed aggregates and selected columns", async () => {
    expect(fileSpec.safeParse({ title: "T", format: "pdf", blocks: [{ ...table, rows: [[999]] }] }).success).toBe(false);
    await expect(resolve([{ ...table, ref: "R3" }])).rejects.toThrow(/again/);
    await expect(resolve([{ ...table, columns: ["wrong"] }])).rejects.toThrow(/Available/);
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
    expect(pages.filter(p => p.includes("<a:tbl>"))).toHaveLength(pages.length - 1);
    expect(pages.join("").match(/₹\d+\.15/g)).toHaveLength(200);
  });
  it("embeds chart values with an editable workbook", async () => {
    const doc = await resolve([{ type: "chart", ref: "R1", kind: "bar", label: "name", values: ["fee"] }]);
    const deck = unzipSync((await slides(doc)).bytes);
    const chart = strFromU8(deck["ppt/charts/chart1.xml"]);
    for (const r of records().all()[0].rows) expect(chart).toContain("<c:v>" + r.fee + "</c:v>");
    expect(Object.keys(deck).some(k => k.startsWith("ppt/embeddings/") && k.endsWith(".xlsx"))).toBe(true);
  });
});
