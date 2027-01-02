import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { createPending, confirmPending } from "@/server/ai/agent/pending";
import { questions, subjects, agentWork, aiChatMessages, enrolments, students, testQuestions, tests as exams } from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { clearHistory } from "@/server/ai/agent/loop";
import { attachment, saveAttachment } from "@/server/ai/agent/files";
import { toolByName, toolDefs } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";
import { findFiles } from "@/server/ai/agent/documents/history";
import * as printer from "@/server/ai/agent/documents/pdf";
import { startReports, reportsPage, runReports, singleStudent } from "@/server/ai/agent/documents/bulk";
import { download } from "@/server/ai/agent/documents/download";
import { letterhead, saveLetterhead } from "@/server/ai/agent/documents/letterhead";
import { createFile } from "@/server/ai/agent/documents/store";
import { loadPaper, paperReader } from "@/server/ai/agent/documents/paper";
import * as generation from "@/server/ai/agent/documents/shortage";
import { agrees, type Selection } from "@/server/ai/agent/documents/bank";
import { reportDocument } from "@/server/ai/agent/documents/report";
import { makeFile } from "@/server/ai/agent/make-file";
import { meeting } from "@/server/ai/agent/documents/meeting";
import { fileSpec, resolveSpec } from "@/server/ai/agent/documents/spec";
import { strFromU8, unzipSync } from "fflate";
import { listTests } from "@/server/tests";
import { GET } from "@/app/api/assistant/files/[id]/route";
import { AuthzError } from "@/lib/errors";
import { getDb } from "@/db";
import { assistantContext } from "@/server/ai/agent/request";
import { anotherSetAction, exportReportAction, onlineDraftAction, remakeFileAction } from "@/server/ai/agent/documents/action";
import { replay } from "@/server/ai/agent/documents/replay";
import { Workbook } from "exceljs";
import { retainExample } from "@/server/ai/agent/documents/workbook";

vi.mock("next/server", async importOriginal => ({ ...await importOriginal<typeof import("next/server")>(), after: vi.fn() }));
vi.mock("@/db", async importOriginal => ({ ...await importOriginal<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/server/ai/agent/request", () => ({ assistantContext: vi.fn() }));

let db: DB, owner: Scope, teacher: Scope, student: Scope;
const ctx = (scope: Scope) => ({ db, scope, ip: "", now: new Date() });
const file = { title: "December", date: "28 Dec 2026", blocks: [{ type: "paragraph" as const, text: "Example" }] };
const get = (id: string, query = "") => GET(new Request("https://example.test/api/assistant/files/" + id + query), { params: Promise.resolve({ id }) });
beforeAll(async () => {
  db = await createTestDb("multi");
  vi.mocked(getDb).mockResolvedValue(db);
  owner = makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!);
  teacher = makeScope((await loadAuthedUser(db, DEMO_IDS.teacherMath))!);
  student = makeScope((await loadAuthedUser(db, DEMO_IDS.student))!);
  await setSwitch(db, owner, DEMO_IDS.geeta, "assistant", true);
});

describe("private assistant downloads", () => {
  it("finds only the maker’s available downloads on the requested day in India", async () => {
    const card = await createFile(ctx(owner), { ...file, title: "Fee list" }, "csv");
    const id = card.href.split("/").pop()!;
    const end = new Date();
    end.setUTCHours(18, 29, 59, 0);
    await db.update(agentWork).set({ createdAt: end }).where(eq(agentWork.id, id));
    const day = end.toISOString().slice(0, 10);
    expect((await findFiles(ctx(owner), "fee list", day, day))[0].href).toBe(card.href);
    expect((await findFiles(ctx(owner), "fee list"))[0].href).toBe(card.href);
    await expect(findFiles(ctx(teacher), "fee list", day, day)).rejects.toThrow(/No available/);
    await db.update(agentWork).set({ createdAt: new Date(+end + 1000) }).where(eq(agentWork.id, id));
    await expect(findFiles(ctx(owner), "fee list", day, day)).rejects.toThrow(/No available/);
  });

  it("reopens 200 cards and resumes a 60-page handout after a page 40 failure without reprinting earlier sheets", async () => {
    const pages = Array.from({ length: 60 }, (_, i) => {
      const a = i % 8 + 2, b = Math.floor(i / 8) + 2, x = i + 3, c = a * x + b;
      return [{ type: "heading" as const, text: "Practice " + (i + 1) + " · Solve " + a + "x + " + b + " = " + c },
        { type: "paragraph" as const, text: "Subtract " + b + " from both sides. That leaves " + a + "x = " + (c - b) + ". Divide both sides by " + a + " to get x = " + x + "." },
        { type: "paragraph" as const, text: "Check by substitution. " + a + " × " + x + " + " + b + " = " + c + "." },
        { type: "paragraph" as const, text: "Try it yourself. What happens to x if you add " + a + " to the right side?" },
        { type: "list" as const, items: Array(8).fill("______________________________________________________________") }];
    });
    const docs = [
      { title: "Linear equations", date: "28 Dec 2026", blocks: pages.flatMap((p, i) => i ? [{ type: "page_break" as const }, ...p] : p) },
      { title: "Student ID cards", date: "28 Dec 2026", blocks: [], print: { pages: [], landscape: false, framed: false,
        ids: Array.from({ length: 200 }, (_, i) => ["Sample student " + (i + 1), "Maths", "Roll " + (i + 1)]) } },
    ];
    const render = printer.pdf;
    const printed: number[] = [];
    let fail = true;
    const spy = vi.spyOn(printer, "pdf").mockImplementation(async doc => {
      if (doc.pageNumber === 40 && fail) { fail = false; throw Error("interrupted"); }
      if (doc.pageNumber) printed.push(doc.pageNumber);
      return render(doc);
    });
    try {
      for (const [i, doc] of docs.entries()) {
        printed.length = 0;
        const card = await createFile(ctx(owner), doc, "pdf");
        const id = card.href.split("/").pop()!, count = i ? 25 : 60;
        const status = async () => (await reportsPage(db, owner, id, null))!.text();
        expect(await status()).toContain("0 of " + count);
        expect(await reportsPage(db, teacher, id, null)).toBeNull();
        expect((await reportsPage(db, owner, id, null, "stop"))?.status).toBe(303);
        await runReports(db, id, owner.userId);
        expect(await status()).toContain("Paused");
        await reportsPage(db, owner, id, null, "continue");
        await runReports(db, id, owner.userId);
        if (!i) {
          expect(await status()).toContain("39 of 60 pages ready · Paused");
          expect(await reportsPage(db, owner, id, "all")).toBeNull();
          await reportsPage(db, owner, id, null, "continue");
          await runReports(db, id, owner.userId);
        }
        expect(await status()).toContain("Download PDF");
        expect(printed).toEqual(Array.from({ length: count }, (_, j) => j + 1));
        const pdf = await (await reportsPage(db, owner, id, "all"))!.arrayBuffer();
        expect((await (await import("pdf-lib")).PDFDocument.load(pdf)).getPageCount()).toBe(count);
        expect(await (await download(db, owner, id, false))!.arrayBuffer()).toEqual(pdf);
      }
    } finally {
      spy.mockRestore();
    }
  }, 90000);
  it("omits the fee section for an enrolment with no agreement, even with database zero defaults", async () => {
    const branchId = DEMO_IDS.geeta;
    const [student] = await db.insert(students).values({ branchId, name: "Practice learner", phone: "9000008899" }).returning();
    const [row] = await db.insert(enrolments).values({ branchId, studentId: student.id,
      batchId: DEMO_IDS.batchGnMaths10, joinedOn: "2026-12-01" }).returning();
    try {
      const page = () => singleStudent(ctx(owner), student.id).then(doc => JSON.stringify(doc.blocks));
      expect(await page()).not.toContain("Fee account");
      await db.update(enrolments).set({ baseFeePaise: 100000, discountPaise: 100000 }).where(eq(enrolments.id, row.id));
      expect(await page()).toContain("Fee account");
    } finally {
      await db.delete(enrolments).where(eq(enrolments.id, row.id));
      await db.delete(students).where(eq(students.id, student.id));
    }
  });

  it("restores paused report progress for the owner alone", async () => {
    await expect(startReports(ctx(teacher))).rejects.toThrow();
    const link = await startReports(ctx(owner));
    const id = link.href.split("/").pop()!;
    vi.mocked(assistantContext).mockResolvedValue({ ...ctx(owner), child: undefined });
    expect((await get(id)).headers.get("content-type")).toBe("application/pdf");
    expect(await (await get(id, "?view=1")).text()).toContain("reports ready");
    expect((await get(id, "?batch=0")).status).toBe(404);
    expect(await reportsPage(db, teacher, id, null, "stop")).toBeNull();
    expect(await reportsPage(db, owner, id, "0")).toBeNull();
    expect((await reportsPage(db, owner, id, null, "stop"))?.status).toBe(303);
    expect(await (await reportsPage(db, owner, id, null))?.text()).toContain("Paused");
    await reportsPage(db, owner, id, null, "continue");
    expect(await (await reportsPage(db, owner, id, null))?.text()).toContain(">Stop<");
    await runReports(db, id, owner.userId);
    const batch = await get(id, "?batch=0");
    expect(batch.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await batch.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");
    const zip = await get(id, "?batch=0&zip=1");
    expect(zip.headers.get("content-type")).toBe("application/zip");
    const pages = Object.entries(unzipSync(new Uint8Array(await zip.arrayBuffer())));
    expect(pages.length).toBeGreaterThan(0);
    for (const [name, bytes] of pages) {
      expect(name).toMatch(/\.pdf$/);
      expect(strFromU8(bytes.slice(0, 5))).toBe("%PDF-");
    }
    expect(await reportsPage(db, teacher, id, "0", undefined, true)).toBeNull();
  });

  it("keeps letterhead scoped to the managed centre and can clear it", async () => {
    const form = new FormData();
    form.set("branch", DEMO_IDS.geeta);
    form.set("signature", "Principal");
    await expect(saveLetterhead(db, teacher, form)).rejects.toThrow();
    await saveLetterhead(db, owner, form);
    expect(await letterhead(db, DEMO_IDS.geeta)).toEqual({ signature: "Principal" });
    form.set("signature", "");
    await saveLetterhead(db, owner, form);
    expect(await letterhead(db, DEMO_IDS.geeta)).toEqual({});
    form.set("branch", "other");
    await expect(saveLetterhead(db, owner, form)).rejects.toThrow();
  });
  it("does not mislabel a substring match as an exact batch", async () => {
    const results = new WorkResults();
    results.add({ title: "List", source: { tool: "query_data", args: { dataset: "students", filters: [{ column: "batch", op: "contains", value: "A" }] } }, asOf: "2026-12-28", basis: "",
      columns: [{ key: "batches", type: "text", label: "Batches" }], rows: [{ batches: "Airforce Science" }] });
    await expect(makeFile({ ...ctx(owner), results, userText: "only batch A" }, {
      title: "List", format: "xlsx", blocks: [{ type: "table", ref: "R1" }],
    })).rejects.toThrow(/full batch name/);
  });
  it("uses the uploaded headings and scoped rows even when the read selected fewer columns", async () => {
    const book = new Workbook(), sheet = book.addWorksheet("Fees");
    sheet.addRows([["Centre register"], ["Student", "Balance"], ["Former enrolment", 900]]);
    const bytes = new Uint8Array(await book.xlsx.writeBuffer());
    const upload = await saveAttachment(db, owner, new File([bytes], "fees.xlsx"));
    const results = new WorkResults(), query = toolByName("query_data")!;
    await query.prepare({ ...ctx(owner), results }, query.schema.parse({ dataset: "fees", columns: ["student"] }));
    const card = await makeFile({ ...ctx(owner), results, attachments: [upload.id] }, fileSpec.parse({
      title: "Fees", format: "xlsx", example: { replace: true, header: 1 }, blocks: [{ type: "table", ref: "R1", columns: ["student"] }],
    }));
    const response = await download(db, owner, card.href.split("/").pop()!, false);
    const copy = new Workbook();
    await copy.xlsx.load(await response!.arrayBuffer());
    const out = copy.worksheets[0];
    expect(out.getCell("A1").value).toBe("Centre register");
    expect(out.getCell("A3").value).not.toBe("Former enrolment");
    expect(out.getCell("B3").value).toBeTypeOf("number");
    expect(out.rowCount).toBe(results.get("R1")!.rows.length + 2);
  });

  it("fills only blank cells under the selected headings and leaves formulas, styles and other sheets intact", async () => {
    const book = new Workbook(), sheet = book.addWorksheet("Register", { pageSetup: { orientation: "landscape" } });
    sheet.getRow(3).values = ["Balance", "Student name", "Bus route", "Double"];
    sheet.getCell("A4").numFmt = "0.00";
    sheet.getCell("D4").value = { formula: "A4*2", result: 2 };
    sheet.getCell("A5").value = { formula: "SUM($A$4:$A$4)", result: 1 };
    sheet.getCell("D5").value = { formula: "2+2", result: 4 };
    book.addWorksheet("Notes").getCell("B4").value = "Do not change";
    const bytes = Buffer.from(await book.xlsx.writeBuffer());
    const upload = await saveAttachment(db, owner, new File([new Uint8Array(bytes)], "register.xlsx"));
    const original = await attachment(db, owner, upload.id);
    // Shared reader contract. A grid alone loses both the physical row offsets and the original package.
    await db.update(agentWork).set({ data: { ...original, ...retainExample("xlsx", bytes),
      parts: original.parts!.map((p, i) => ({ ...p, sheetPath: "xl/worksheets/sheet" + (i + 1) + ".xml", rowNumbers: [3, 4] })) }
    }).where(eq(agentWork.id, upload.id));
    const results = new WorkResults();
    results.add({ title: "Fees", basis: "Sample", asOf: "2026-12-28", source: { tool: "query_data", args: { dataset: "fees" } },
      columns: [{ key: "student", label: "Student", type: "text" }, { key: "balance", label: "Balance", type: "rupees" }],
      rows: [{ student: "=1+2 & Co", balance: 53.25 }] });
    const spec = { format: "xlsx", title: "Fees", example: { fill: true }, blocks: [{ type: "table", ref: "R1" }] } as const;
    const context = { ...ctx(owner), results, attachments: [upload.id] };
    const card = await makeFile(context, fileSpec.parse(spec));
    expect(card.title).toContain("Bus route");
    const response = await download(db, owner, card.href.split("/").pop()!, false);
    const output = Buffer.from(await response!.arrayBuffer());
    const before = unzipSync(bytes), after = unzipSync(output);
    for (const path of Object.keys(before)) if (!["xl/worksheets/sheet1.xml", "xl/workbook.xml"].includes(path)) expect(after[path]).toEqual(before[path]);
    expect(strFromU8(after["xl/workbook.xml"])).toContain('fullCalcOnLoad="1"');
    const copy = new Workbook();
    await copy.xlsx.load(new Uint8Array(output).buffer);
    const written = copy.getWorksheet("Register")!;
    expect(written.getCell("A4").value).toBe(53.25);
    expect(written.getCell("A4").numFmt).toBe("0.00");
    expect(written.getCell("B4").value).toBe("=1+2 & Co");
    expect(written.getCell("C4").value).toBeNull();
    expect(written.getCell("D4").formula).toBe("A4*2");
    expect(written.getCell("D4").result).toBeUndefined();
    expect(written.getCell("A5").formula).toBe("SUM($A$4:$A$4)");
    expect(written.getCell("A5").result).toBeUndefined();
    expect(written.getCell("D5").result).toBe(4);
    await expect(makeFile({ ...context, scope: teacher }, fileSpec.parse(spec))).rejects.toThrow();
  });
  it("bounds simultaneous renders and refuses oversized work before loading a renderer", async () => {
      const starts: number[] = [];
      const requests = Array.from({ length: 10 }, (_, i) => createFile({ ...ctx(owner), emit(event) {
        if (event.type === "step" && event.step.status === "done") starts.push(i);
      } }, file, "pdf"));
      const stop = new AbortController();
      const cancelled = createFile({ ...ctx(owner), signal: stop.signal }, file, "pdf");
      stop.abort();
      await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
      const files = await Promise.all(requests);
      expect(new Set(files.map(f => f.href)).size).toBe(10);
      expect(starts).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    await expect(createFile(ctx(owner), { ...file, blocks: [{ type: "table", title: "Register", basis: "",
      columns: [], rows: Array.from({ length: 5000 }, () => Array(12).fill(1)) }] }, "pdf")).rejects.toThrow(/one batch or one month/);
  });
  it("purges expired bytes on download while a chat remake still works", async () => {
    vi.mocked(assistantContext).mockResolvedValue({ db, scope: owner, child: undefined, ip: "" });
    const card = await makeFile(ctx(owner), { title: file.title, blocks: file.blocks, format: "pdf" });
    const id = card.href.split("/").pop()!;
    await db.insert(aiChatMessages).values({ userId: owner.userId, role: "assistant", cards: [card] });
    await db.update(agentWork).set({ createdAt: new Date(Date.now() - 31 * 86400000) }).where(eq(agentWork.id, id));
    expect(await download(db, owner, id, false)).toBeNull();
    expect(await db.select().from(agentWork).where(eq(agentWork.id, id))).toEqual([]);
    const remake = await remakeFileAction(id);
    if ("error" in remake) throw Error(remake.error);
    expect(remake.card.href).not.toBe(card.href);
  });
  it("edits a scoped projection, preserves older files and keeps contacts out of the model", async () => {
    const query = toolByName("query_data")!, file = toolByName("make_file")!, results = new WorkResults();
    await query.prepare({ ...ctx(owner), results }, query.schema.parse({ dataset: "fees", columns: ["student", "balance"] }));
    const first = await file.prepare({ ...ctx(owner), results }, file.schema.parse({ format: "xlsx", title: "Fees",
      blocks: [{ type: "table", ref: "R1", blank_columns: ["Photo", "Signature"] }] }));
    if (first.kind !== "answer" || first.card?.type !== "file") throw Error();
    const revised = await file.prepare(ctx(owner), file.schema.parse({ format: "csv", edit: {
      add_columns: ["phone"], remove_columns: ["photo"], unpaid_only: true, sort_by: "amount", descending: true } }));
    if (revised.kind !== "answer" || revised.card?.type !== "file") throw Error();
    const getFile = (href: string) => download(db, owner, href.split("/").pop()!, false);
    const csv = await (await getFile(revised.card.href))!.text();
    expect(csv).toContain("Phone");
    expect(csv).toContain("Blank fields to fill in");
    expect(csv).not.toContain("Photo");
    expect(csv).toMatch(/\d{10}/);
    expect(JSON.stringify(revised.model)).not.toMatch(/\d{10}|Demo Student/);
    expect((await getFile(first.card.href))?.status).toBe(200);
    expect(first.card.href).not.toBe(revised.card.href);
    expect(revised.card.title).toContain("Added phone");
    expect(revised.card.name).toContain("Sorted by amount");
    const thread = { ...ctx(owner), fileIds: [revised.card.href.split("/").pop()!, first.card.href.split("/").pop()!] };
    const undo = await file.prepare(thread, file.schema.parse({ edit: { undo: true } }));
    expect(undo).toMatchObject({ kind: "answer", card: { href: first.card.href } });
    expect((await replay(thread, undefined, "Fees.xlsx")).spec.format).toBe("xlsx");
    const restricted = { ...ctx(owner), fileIds: [first.card.href.split("/").pop()!] };
    expect((await replay(restricted, undefined, "Fees")).spec.format).toBe("xlsx");
    await expect(replay(restricted, undefined, "Attendance")).rejects.toThrow();
    await expect(replay(ctx(owner), undefined, "Fees")).rejects.toThrow(/Which file/);
    const doc = await file.prepare(ctx(owner), file.schema.parse({ edit: {}, landscape: true, format: "docx" }));
    if (doc.kind !== "answer" || doc.card?.type !== "file") throw Error();
    const xml = strFromU8(unzipSync(new Uint8Array(await (await getFile(doc.card.href))!.arrayBuffer()))["word/document.xml"]);
    expect(xml).toContain("landscape");
    expect(xml).toContain("Phone");
  });
  it("delivers the remaining downloads after a format fails and flags drafted wording", async () => {
    const file = toolByName("make_file")!, query = toolByName("query_data")!, results = new WorkResults(), emit = vi.fn();
    await query.prepare({ ...ctx(owner), results }, query.schema.parse({ dataset: "fees" }));
    const response = await file.prepare({ ...ctx(owner), results, emit }, file.schema.parse({ title: "Letters", half_page: true,
      formats: ["pdf", "pptx", "docx"], blocks: [{ type: "fee_reminders", ref: "R1" }] }));
    expect(response).toMatchObject({ model: { files: ["pdf", "docx"], failed: [expect.stringContaining("pptx")] } });
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ card: expect.objectContaining({ format: "docx" }) }));
    const draft = await makeFile({ ...ctx(owner), userText: "Receipt for ₹500" }, { format: "docx", title: "Receipt",
      blocks: [{ type: "paragraph", text: "Received ₹500" }, { type: "fields", labels: ["Name"] },
        { type: "blank_table", caption: "Payment", columns: ["Date", "Mode"], rows: 2 }, { type: "signatures", labels: ["Received by"] }] });
    expect(draft.title).toContain("Please check the wording");
    expect(await file.prepare(ctx(owner), file.schema.parse({ edit: {}, format: "pdf", complete: true }))).toMatchObject({ card: { format: "pdf" }, model: { complete: true } });
  });
  it("uses the requested difficulty for each bank section", async () => {
    const { selectBank } = await import("@/server/ai/agent/documents/bank");
    const [maths] = (await db.select().from(subjects).where(eq(subjects.programmeId, DEMO_IDS.progJunior))).filter(s => s.name === "Maths");
    const chapter = "Level selection";
    await db.insert(questions).values((["easy","medium","hard"] as const).map((difficulty,i) => ({
      branchId: DEMO_IDS.geeta, subjectId: maths.id, type: "mcq_single" as const, chapter, difficulty,
      body: "Solve x + " + (i+1) + " = 8.", options: ["7","6","5","3"], answer: { options: [i] }, explanation: "Subtract the constant."
    })));
    const paper = await selectBank(ctx(owner), { batch: DEMO_IDS.batchGnMaths10, difficulty: "medium",
      sections: [{subject:"Maths",chapter,count:1},{subject:"Maths",chapter,count:1,difficulty:"hard"}] }, {});
    expect(paper.questions.map(q=>q.body)).toEqual(["Solve x + 2 = 8.","Solve x + 3 = 8."]);
  });
  it("rejects a repeated shortage stem across sections even if both independent checks passed", async () => {
    const item = { type: "numeric" as const, body: "What is 7 plus 6?", numericAnswer: 13,
      explanation: "Add the numbers.", options: [], difficulty: "easy" as const, topic: "Addition",
      difficultyReason: "One addition", basedOn: [] };
    const spy = vi.spyOn(generation, "writeShortages").mockResolvedValueOnce([[item], [{ ...item, body: " WHAT is 7  plus 6? " }]]);
    try {
      await expect(loadPaper(ctx(teacher), { type: "questions", bank: { batch: DEMO_IDS.batchGnMaths10,
        sections: ["Addition A", "Addition B"].map(chapter => ({ subject: "Maths", chapter, count: 1 })) } }))
        .rejects.toThrow("same stem");
    } finally { spy.mockRestore(); }
  });

  it("keeps both 100-question sets, marking keys, solutions and confirmed online picks together", async () => {
    vi.mocked(assistantContext).mockResolvedValue({ db, scope: owner, child: undefined, ip: "" });
    const [maths] = (await db.select().from(subjects).where(eq(subjects.programmeId, DEMO_IDS.progJunior))).filter(s => s.name === "Maths");
    const chapters = ["Linear equations with constants", "Linear equations with brackets"];
    const bank = Array.from({ length: 100 }, (_, i) => {
      const a = i % 8 + 2, b = Math.floor(i / 8) + 2, x = (i * 7) % 29 + 2;
      const rhs = i < 50 ? a * x + b : a * (x + b);
      const body = "Solve " + (i < 50 ? a + "x + " + b : a + "(x + " + b + ")") + " = " + rhs + ".";
      const options = [x + 1, x - 1, x, x + 2].map(v => "x = " + v);
      const explanation = i < 50 ? "Subtract " + b + " to get " + a + "x = " + (rhs - b) + ". Divide by " + a + "."
        : "Divide by " + a + " to get x + " + b + " = " + (rhs / a) + ". Subtract " + b + ".";
      return { branchId: DEMO_IDS.geeta, subjectId: maths.id, type: "mcq_single" as const, chapter: chapters[Number(i >= 50)],
        body, options, answer: { options: [2] }, explanation: explanation + " So x = " + x + "." };
    });
    await db.insert(questions).values(bank);
    const context = { ...ctx(owner), results: new WorkResults() };
    const extras: unknown[] = [];
    const card = await makeFile({ ...context, emit: e => { if (e.type === "card") extras.push(e.card); } },
      { title: "Linear equations", format: "pdf", blocks: [{ type: "questions", sets: ["A", "B"], with_answers: true,
        solutions: "separate", bank: { batch: DEMO_IDS.batchGnMaths10, minutes: 90,
          sections: chapters.map(chapter => ({ subject: "Maths", chapter, count: 50, marks: 2, negative: .5 })) } }] });
    if (!("answerKey" in card)) throw Error("No key");
    expect(extras).toMatchObject([{ type: "file", title: "Worked solutions" }]);
    expect(card.answerKey.title).toBe("Answer key");
    const id = card.href.split("/").pop()!;
    const draft = await onlineDraftAction(id, new Date(Date.now() + 86400000).toISOString(), new Date(Date.now() + 172800000).toISOString());
    if (!("testId" in draft)) throw Error(draft.error);
    const [test] = await db.select().from(exams).where(eq(exams.id, draft.testId));
    expect(test.status).toBe("draft");
    const picks = await db.select().from(testQuestions).where(eq(testQuestions.testId, test.id)).orderBy(testQuestions.ord);
    expect(picks).toHaveLength(100);
    expect(picks.every(q => q.marks === 200 && q.negative === 50)).toBe(true);
    expect(picks.map(q => q.body).sort()).toEqual(bank.map(q => q.body).sort());
    const preview = await toolByName("publish_test")!.prepare(context, { test: test.title });
    if (preview.kind !== "preview") throw Error(JSON.stringify(preview));
    const pending = await createPending(db, owner, "publish_test", preview.payload, preview.preview);
    expect((await db.select().from(exams).where(eq(exams.id, test.id)))[0].status).toBe("draft");
    const confirmed = await confirmPending(db, owner, pending.actionId);
    expect(confirmed).toMatchObject({ ok: true });
    expect((await db.select().from(exams).where(eq(exams.id, test.id)))[0].status).toBe("published");
    await db.delete(exams).where(eq(exams.id, draft.testId));
    await db.delete(questions).where(eq(questions.chapter, chapters[0]));
    await db.delete(questions).where(eq(questions.chapter, chapters[1]));
  });
  it("reuses the exact bank selection, supports another set and saves a hidden online draft", async () => {
    const context = { ...ctx(owner), results: new WorkResults() };
    vi.mocked(assistantContext).mockResolvedValue({ db, scope: owner, child: undefined, ip: "" });
    const card = await makeFile(context, { format: "pdf", title: "Algebra", blocks: [{ type: "questions",
      bank: { batch: DEMO_IDS.batchGnMaths10, subject: "Maths", chapter: "Algebra", count: 3, minutes: 20 } }] });
    const id = card.href.split("/").pop()!, original = await replay(context, id);
    const copy = await remakeFileAction(id);
    if (!("card" in copy)) throw Error(copy.error);
    expect((await replay(context, copy.card.href.split("/").pop()!)).edition).toEqual(original.edition);
    const other = await anotherSetAction(id);
    if (!("card" in other)) throw Error(other.error);
    expect((await replay(context, other.card.href.split("/").pop()!)).edition?.seed).not.toEqual(original.edition?.seed);
    // A paper that came with a key gets a new key with its new set.
    const keyed = await anotherSetAction(id, true);
    if (!("card" in keyed)) throw Error(keyed.error);
    expect(keyed.card).toMatchObject({ answerKey: { title: expect.stringContaining("Answer key") } });
    const window = [new Date(Date.now() + 86400000).toISOString(), new Date(Date.now() + 172800000).toISOString()] as const;
    const [draft, retry] = await Promise.all([onlineDraftAction(id, ...window), onlineDraftAction(id, ...window)]);
    if (!("testId" in draft)) throw Error(draft.error);
    expect(retry).toEqual(draft);
    expect((await db.select().from(exams).where(eq(exams.id, draft.testId)))[0].status).toBe("draft");
    await expect(remakeFileAction(id)).resolves.toMatchObject({ error: expect.stringContaining("fresh paper") });
    await db.delete(exams).where(eq(exams.id, draft.testId));
  });
  it("uses the batch bank before new questions and marks only the teacher copy", async () => {
    const bank = { batch: DEMO_IDS.batchGnMaths10, subject: "Maths", chapter: "Algebra", count: 4 };
    const fill = { type: "questions" as const, bank };
    const spy = vi.spyOn(generation, "writeShortages").mockResolvedValueOnce([[{ type: "numeric", body: "Solve x + 5 = 12.",
      numericAnswer: 7, explanation: "Subtract five.", options: [], difficulty: "easy", topic: "Algebra", difficultyReason: "One subtraction", basedOn: [] }]]);
    const state: Selection = {};
    const paper = await paperReader(ctx(teacher), state)(fill);
    expect(spy.mock.calls[0][3][0].count).toBe(1);
    spy.mockRestore();
    expect(paper.origin).toMatchObject({ bank: 3, written: 1 });
    expect(JSON.stringify(paper.questions)).not.toMatch(/2x \+ 3|5x - 7/);
    expect(JSON.stringify(paper.questions)).not.toMatch(/Teacher review|Subtract five/);
    const key = await paperReader(ctx(teacher), state)({ ...fill, key_only: true });
    expect(key.questions.filter(q => q.solution?.includes("Teacher review"))).toHaveLength(1);
    expect((await loadPaper(ctx(teacher), { ...fill, bank: { ...bank, count: 3 } })).origin?.written).toBe(0);
    // A student asking the same gets their own released questions, never the bank (ai-student-practice.test.ts).
    const own = await loadPaper(ctx(student), fill).catch(() => undefined);
    if (own) expect(own).toMatchObject({ practice: true, origin: { released: true, written: 0 } });
    const mock = await loadPaper(ctx(teacher), { type: "questions", bank: { batch: bank.batch,
      sections: [{ subject: "Mathematics", chapter: "Algebra", count: 2, marks: 2, negative: .5 },
        { subject: "Maths", count: 1, marks: 3 }] } });
    expect(mock.marks).toBe(7);
    expect(mock.penalty).toContain("0.5");
    expect(agrees({ body: "Solve x", type: "numeric", options: [], answer: { value: 6 }, explanation: "x = 7." })).toBe(false);
    expect(agrees({ body: "Solve x", type: "numeric", options: [], answer: { value: 6 }, explanation: "Check: 3x + 2 = 20." })).toBe(true);
  });
  it("warns on the card but still prints a saved test with a suspect answer", async () => {
    const [q] = await db.select().from(testQuestions).where(eq(testQuestions.type, "numeric")).limit(1);
    await db.update(testQuestions).set({ explanation: "Answer is 99999." }).where(eq(testQuestions.id, q.id));
    try {
      const card = await makeFile(ctx(teacher), { format: "pdf", title: "Test", blocks: [{ type: "questions", test: q.testId }] });
      expect(card.title).toContain("Check saved answers");
    } finally {
      await db.update(testQuestions).set({ explanation: q.explanation }).where(eq(testQuestions.id, q.id));
    }
  });
  it("registers the tool, returns only file metadata, and checks the session and owner on each request", async () => {
    const tool = toolByName("make_file")!;
    expect(toolDefs([tool])[0].function.name).toBe("make_file");
    const results = new WorkResults();
    results.add({ title: "Roster", rows: [{ name: "Example Student" }], columns: [{ key: "name", label: "Student", type: "text" }],
      basis: "December", asOf: "2026-12-28", source: { tool: "query_data", args: {} } });
    const r = await tool.prepare({ ...ctx(owner), results }, tool.schema.parse({
      format: "pdf", title: "नाम / December", blocks: [{ type: "table", ref: "R1" }],
    }));
    if (r.kind !== "answer" || r.card?.type !== "file") throw Error("Expected a file");
    expect(JSON.stringify(r.model)).not.toContain("Example Student");
    expect(r.card.previewHref).toBe(r.card.href + "?view=1");
    const id = r.card.href.split("/").pop()!;
    vi.mocked(assistantContext).mockRejectedValue(new AuthzError());
    expect((await get(id)).status).toBe(404);
    vi.mocked(assistantContext).mockResolvedValue({ ...ctx(teacher), child: undefined });
    expect((await get(id)).status).toBe(404);
    vi.mocked(assistantContext).mockResolvedValue({ ...ctx(owner), child: undefined });
    expect((await get("invalid")).status).toBe(404);
    const res = await get(id, "?view=1");
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("Content-Disposition")).toContain("inline;");
    expect(res.headers.get("Content-Disposition")).toContain(encodeURIComponent("नाम December.pdf"));
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    expect((await res.arrayBuffer()).byteLength).toBe(r.card.bytes);
    expect((await get(id)).headers.get("Content-Disposition")).toContain("attachment;");
    await expect(attachment(db, owner, id)).rejects.toThrow(/unavailable/);
    await db.update(agentWork).set({ createdAt: new Date(Date.now() - 2 * 86400000) }).where(eq(agentWork.id, id));
    const upload = await saveAttachment(db, owner, new File(["Hello"], "hello.txt"));
    expect((await attachment(db, owner, upload.id)).text).toBe("Hello");
    expect((await get(upload.id)).status).toBe(404);
    expect((await get(id)).status).toBe(200);
    await clearHistory(db, owner.userId);
    expect((await get(id)).status).toBe(404);
    expect(await db.select().from(agentWork).where(eq(agentWork.id, id))).toHaveLength(0);
  });
  it("keeps the original PDF after a week, a rename and departure, then blocks a revoked maker", async () => {
    const id = DEMO_IDS.stuAarav;
    const [person] = await db.select().from(students).where(eq(students.id, id));
    const [membership] = await db.select().from(enrolments).where(eq(enrolments.studentId, id));
    const card = await createFile(ctx(teacher), { ...file, title: person.name, blocks: [{ type: "paragraph", text: membership.status }] }, "pdf");
    const key = card.href.split("/").pop()!;
    const load = async () => Buffer.from(await (await download(db, teacher, key, false))!.arrayBuffer());
    const initial = await load();
    expect(initial.subarray(0, 5).toString()).toBe("%PDF-");
    try {
      await db.update(agentWork).set({ createdAt: new Date(Date.now() - 7 * 86400000) }).where(eq(agentWork.id, key));
      expect((await load()).equals(initial)).toBe(true);
      await db.update(students).set({ name: "Updated sample" }).where(eq(students.id, id));
      expect((await load()).equals(initial)).toBe(true);
      await db.update(enrolments).set({ status: "dropped" }).where(eq(enrolments.id, membership.id));
      expect((await load()).equals(initial)).toBe(true);
      vi.mocked(assistantContext).mockResolvedValue({ ...ctx(teacher), child: undefined });
      await setSwitch(db, owner, DEMO_IDS.geeta, "assistant", false);
      const denied = await get(key);
      expect(denied.status).toBe(404);
      expect(await denied.text()).toContain("no longer have access");
    } finally {
      vi.mocked(assistantContext).mockRejectedValue(new AuthzError());
      await setSwitch(db, owner, DEMO_IDS.geeta, "assistant", true);
      await db.update(enrolments).set({ status: membership.status }).where(eq(enrolments.id, membership.id));
      await db.update(students).set({ name: person.name }).where(eq(students.id, id));
    }
  });
  it("enforces expiry on read, cleans up on the next write and excludes revoked access", async () => {
    const id = (await createFile(ctx(teacher), file, "csv")).href.split("/").pop()!;
    expect((await download(db, teacher, id, true))?.headers.get("Content-Disposition")).toContain("attachment;");
    await setSwitch(db, owner, DEMO_IDS.geeta, "assistant", false);
    expect(await download(db, teacher, id, false)).toBeNull();
    await setSwitch(db, owner, DEMO_IDS.geeta, "assistant", true);
    await db.update(agentWork).set({ createdAt: new Date(Date.now() - 31 * 86400000) }).where(eq(agentWork.id, id));
    expect(await download(db, teacher, id, false)).toBeNull();
    await createFile(ctx(teacher), file, "csv");
    expect(await db.select().from(agentWork).where(eq(agentWork.id, id))).toHaveLength(0);
  });
  it("reloads a scoped report from the source and rejects a forged financial request", async () => {
    const source = { tool: "centre_overview", args: {} };
    const doc = await reportDocument(ctx(owner), source);
    expect(doc.blocks.some(b => b.type === "table" && b.columns.some(c => c.type === "rupees"))).toBe(true);
    const session = (scope: Scope) => ({ ...ctx(scope), branchNames: "", child: undefined });
    vi.mocked(assistantContext).mockResolvedValue(session(owner));
    const out = await exportReportAction(source, "xlsx");
    expect(out).toMatchObject({ card: { format: "xlsx", type: "file" } });
    vi.mocked(assistantContext).mockResolvedValue(session(teacher));
    expect(await exportReportAction(source, "pdf")).toHaveProperty("error");
    expect(await exportReportAction({ tool: "record_fee", args: {} }, "pdf")).toHaveProperty("error");
  });
  it("evicts oldest files and recreates from a saved plan, never from another user's ID", async () => {
    await clearHistory(db, owner.userId);
    const tool = toolByName("make_file")!;
    const args = { format: "csv", title: "Notes", blocks: file.blocks };
    const result = await tool.prepare(ctx(owner), tool.schema.parse(args));
    if (result.kind !== "answer" || result.card?.type !== "file") throw Error();
    const first = result.card.href.split("/").pop()!;
    await db.insert(aiChatMessages).values({ userId: owner.userId, role: "assistant", cards: [result.card] });
    await db.update(agentWork).set({ createdAt: new Date(Date.now() - 31 * 86400000) }).where(eq(agentWork.ref, "remake:" + first));
    const id = crypto.randomUUID();
    await db.insert(agentWork).values({ id, ref: "export:" + id, userId: owner.userId, kind: "assistant_file",
      branchId: DEMO_IDS.geeta, data: { size: 25 * 1024 * 1024 } });
    const fresh = await createFile(ctx(owner), file, "csv");
    expect((await download(db, owner, fresh.href.split("/").pop()!, false))?.status).toBe(200);
    expect(await download(db, owner, first, false)).toBeNull();
    expect(await db.select().from(agentWork).where(eq(agentWork.id, id))).toHaveLength(0);
    const session = (scope: Scope) => ({ ...ctx(scope), branchNames: "", child: undefined });
    vi.mocked(assistantContext).mockResolvedValue(session(teacher));
    expect(await remakeFileAction(first)).toHaveProperty("error");
    vi.mocked(assistantContext).mockResolvedValue(session(owner));
    expect(await remakeFileAction(first)).toHaveProperty("card");
    await clearHistory(db, owner.userId);
    expect(await remakeFileAction(first)).toHaveProperty("error");
  });
  it("rejects unverified model amounts before rendering", async () => {
    const results = new WorkResults();
    results.add({ title: "Dues", basis: "", asOf: "", columns: [{ key: "amount", label: "Fee", type: "rupees" }],
      rows: [{ amount: 3250 }], source: { tool: "query_data", args: { dataset: "fees" } } });
    const tool = toolByName("make_file")!;
    for (const b of [{ type: "paragraph", text: "Due ₹5,000" }, { type: "list", items: ["Due ₹5,000"] }])
      await expect(tool.prepare({ ...ctx(owner), results }, tool.schema.parse({ format: "pdf", title: "Fees", blocks: [b] }))).rejects.toThrow(/5,000/);
  });
  it("keeps summaries with their tables and charts only series with at least three points", async () => {
    for (const [kind, name] of Object.entries({ student: DEMO_IDS.stuDemo, teacher: DEMO_IDS.teacherMath, staff: DEMO_IDS.adminGeeta, parent: DEMO_IDS.parent })) {
      const doc = await reportDocument(ctx(owner), { tool: "person_report", args: { kind, name } });
      expect(doc.blocks[0].type).toBe("stats");
      expect(doc.blocks.some(b => b.type === "page_break" || b.type === "chart" && b.rows.length < 3)).toBe(false);
      expect(doc.blocks.some(b => b.type === "table")).toBe(true);
      if (kind === "student") {
        expect(doc.blocks.some(b => b.type === "chart")).toBe(false);
        expect(JSON.stringify(doc.blocks)).toContain("overdue since");
      }
      if (kind === "teacher") {
        expect(doc.blocks[1].type).toBe("chart");
        expect(JSON.stringify(doc.blocks)).not.toContain("Needs attention");
        expect(doc.blocks.at(-1)).toMatchObject({ type: "paragraph", text: expect.stringContaining("No records yet for") });
        expect(JSON.stringify(doc.blocks)).not.toMatch(/Upcoming classes|Up to six recorded/);
        expect(JSON.stringify(doc.blocks[0])).not.toMatch(/Not recorded|Classes taken/);
        expect(JSON.stringify(doc.blocks)).toContain("10.7 of 20");
        expect(JSON.stringify(doc.blocks)).toContain("7–9 am");
      }
      expect(doc.blocks.filter(b => b.type === "table" && !b.rows.length)).toEqual([]);
      expect(doc.blocks.filter(b => b.type === "paragraph" && b.text.includes("Not recorded")).length).toBeLessThanOrEqual(1);
    }
  });
  it("makes all four office templates from actual dataset references", async () => {
    const tool = toolByName("query_data")!;
    for (const [type, dataset] of Object.entries({ fee_reminders: "fees", attendance_register: "attendance", marksheet: "test_results", daily_receipts: "payments" })) {
      const results = new WorkResults();
      // An unrestricted test-results lookup now defaults to a period summary. A marksheet needs individual marks.
      const columns = dataset === "test_results" ? ["student", "test_id", "test", "score", "maximum", "rank", "batch"] : undefined;
      await tool.prepare({ ...ctx(owner), results }, tool.schema.parse({ dataset, columns }));
      const r = results.all()[0];
      if (dataset === "attendance") r.rows = r.rows.filter(x => x.batch_id === r.rows[0].batch_id && String(x.date).slice(0, 7) === String(r.rows[0].date).slice(0, 7));
      if (dataset === "test_results") r.rows = r.rows.filter(x => x.test_id === r.rows[0].test_id);
      const spec = fileSpec.parse({ title: "Records", format: "pdf", blocks: [{ type, ref: r.ref }] });
      const doc = await resolveSpec(spec, results, new Date(), async () => { throw Error(); });
      const tables = doc.blocks.flatMap(b => b.type === "table" ? [b] : []);
      expect(tables.length).toBeGreaterThan(0);
      if (dataset === "fees") {
        expect(tables).toHaveLength(new Set(r.rows.filter(x => Number(x.overdue) > 0).map(x => x.student_id)).size);
        expect(doc.blocks.filter(b => b.type === "page_break")).toHaveLength(tables.length - 1);
      }
      if (dataset === "attendance") {
        expect(tables[0].columns.length).toBeGreaterThanOrEqual(29);
        expect(tables[0].rows[0].slice(1).join("")).not.toMatch(/\/\//);
      }
      if (dataset === "test_results") expect(tables[0].rows[0][0]).toBe(1);
      if (dataset === "payments") for (const table of tables) {
        expect(table.rows.at(-1)![0]).toBe("Daily total");
        expect(table.rows.at(-1)![5]).toBeCloseTo(table.rows.slice(0, -1).reduce((sum, row) => sum + Number(row[5]), 0));
      }
      expect(await makeFile({ ...ctx(owner), results }, spec)).toMatchObject({ type: "file", format: "pdf" });
    }
  });
  it("removes unreleased results from a family download", async () => {
    const [test] = (await db.select().from(exams)).filter(t => t.title === "Algebra Unit Test 1");
    const scores = async () => (await reportDocument(ctx(student), { tool: "person_report",
      args: { name: DEMO_IDS.stuDemo, kind: "student" } })).blocks.filter(b => b.type === "table" && b.title === "Released results");
    expect(JSON.stringify(await scores())).toContain(test.title);
    try {
      await db.update(exams).set({ resultsPublishedAt: null }).where(eq(exams.id, test.id));
      expect(JSON.stringify(await scores())).not.toContain(test.title);
    } finally {
      await db.update(exams).set({ resultsPublishedAt: test.resultsPublishedAt }).where(eq(exams.id, test.id));
    }
  });
  it("shares only released, completed tests with five or more distinct students", async () => {
    const [test] = (await db.select().from(exams)).filter(t => t.status === "published" && t.resultsPublishedAt && t.endsAt < new Date());
    const query = toolByName("query_data")!;
    const original = query.prepare;
    let count = 4;
    const spy = vi.spyOn(query, "prepare").mockImplementation(async (context, args) => {
      if ((args as { dataset: string }).dataset !== "test_results") return original(context, args);
      context.results!.add({ title: "Scores", basis: "", asOf: "", columns: [], source: { tool: "query_data", args: {} },
        rows: Array.from({ length: 5 }, (_, i) => ({ test_id: test.id, test: test.title, student_id: "s" + i % count, date: "2026-12-01", score: 7, maximum: 10 })) });
      return { kind: "answer" as const, model: {} };
    });
    const chart = async () => (await meeting(ctx(owner))).blocks.find(b => (b.type === "chart" || b.type === "table") && b.title === "Test results");
    try {
      expect(await chart()).toBeUndefined();
      const sparse = await meeting(ctx(owner));
      expect(sparse.note).toContain("Test results omitted");
      expect(JSON.stringify(sparse.blocks)).not.toMatch(/five learners|at least five/);
      count = 5;
      expect(await chart()).toMatchObject({ rows: [[test.title, 70]] });
      await db.update(exams).set({ resultsPublishedAt: null }).where(eq(exams.id, test.id));
      expect(await chart()).toBeUndefined();
    } finally {
      spy.mockRestore();
      await db.update(exams).set({ resultsPublishedAt: test.resultsPublishedAt }).where(eq(exams.id, test.id));
    }
  });
  it("discards individual details and untrusted prose in a parents' meeting deck", async () => {
    const args = fileSpec.parse({ format: "pptx", title: "Private child", blocks: [{ type: "parents_meeting" }, { type: "paragraph", text: "PRIVATE MARKS" }] });
    const userText = "make a ppt for the parents meeting";
    await expect(makeFile({ ...ctx(owner), userText }, args)).rejects.toThrow();
    args.blocks = [{ type: "parents_meeting" }];
    const card = await makeFile({ ...ctx(owner), userText }, args);
    const response = await download(db, owner, card.href.split("/").pop()!, false);
    const deck = unzipSync(new Uint8Array(await response!.arrayBuffer()));
    const xml = Object.keys(deck).filter(k => k.endsWith(".xml")).map(k => strFromU8(deck[k])).join("");
    expect(xml).not.toMatch(/Private child|PRIVATE MARKS|Demo Student|Aarav|Diya|undefin/);
    expect(xml).toContain("GEETA NAGAR");
    expect(xml).toContain("9000000100");
    for (const s of ["agenda", "How families can help"]) expect(xml).toContain(s);
    await expect(makeFile({ ...ctx(student), userText }, args)).rejects.toThrow();
  });
  it("reads staff test snapshots by title and ID and excludes answers unless requested", async () => {
    const tests = await listTests(db, teacher);
    const t = tests.find(t => t.questions > 0)!;
    const p = await loadPaper(ctx(teacher), { type: "questions", test: t.title });
    expect(p.questions).toHaveLength(t.questions);
    const [first, ...rest] = t.title.split(" ");
    const split = await loadPaper(ctx(teacher), { type: "questions", batch: t.batchName + " " + first, test: rest.join(" ") || first });
    expect(split.title).toBe(p.title);
    const combined = t.batchName + " " + t.title;
    const overlap = t.batchName.split(" ").at(-1) + " " + first;
    expect((await loadPaper(ctx(teacher), { type: "questions", batch: overlap, test: combined })).title).toBe(p.title);
    await expect(loadPaper(ctx(teacher), { type: "questions", batch: "Unknown batch", test: combined })).rejects.toThrow(/saved test/);
    await expect(loadPaper(ctx(teacher), { type: "questions", batch: "Unknown batch", test: t.title })).rejects.toThrow(/saved test/);
    expect(p.questions.every(q => !q.solution)).toBe(true);
    const key = await loadPaper(ctx(teacher), { type: "questions", test: t.id, key_only: true });
    expect(key.questions.every(q => !!q.solution)).toBe(true);
    const emit = vi.fn();
    const pair = await makeFile({ ...ctx(teacher), emit, userText: "paper with answer key and OMR" },
      { format: "pdf", title: "Paper", blocks: [{ type: "questions", test: t.id, with_answers: true, answer_sheet: true }] });
    expect(emit).toHaveBeenCalledWith({ type: "card", card: expect.objectContaining({ title: "OMR answer sheet", parts: 1 }) });
    if (!("answerKey" in pair)) throw Error("Missing separate key");
    expect(pair.answerKey.href).not.toBe(pair.href);
    expect(pair.answerKey.name).toMatch(/Answer key/);
    expect(await download(db, student, pair.answerKey.href.split("/").pop()!, false)).toBeNull();
    await expect(loadPaper(ctx(student), { type: "questions", test: t.id, with_answers: true })).rejects.toThrow();
  });
});
