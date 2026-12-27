import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { agentWork, aiChatMessages, tests as exams } from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { clearHistory } from "@/server/ai/agent/loop";
import { attachment, saveAttachment } from "@/server/ai/agent/files";
import { toolByName, toolDefs } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";
import { download } from "@/server/ai/agent/documents/download";
import { createFile } from "@/server/ai/agent/documents/store";
import { loadPaper } from "@/server/ai/agent/documents/paper";
import { reportDocument } from "@/server/ai/agent/documents/report";
import { makeFile } from "@/server/ai/agent/make-file";
import { meeting } from "@/server/ai/agent/documents/meeting";
import { fileSpec, resolveSpec } from "@/server/ai/agent/documents/spec";
import { strFromU8, unzipSync } from "fflate";
import { listTests } from "@/server/tests";
import { GET } from "@/app/api/assistant/files/[id]/route";
import { getUser } from "@/lib/auth";
import { getDb } from "@/db";
import { assistantContext } from "@/server/ai/agent/request";
import { exportReportAction, remakeFileAction } from "@/server/ai/agent/documents/action";

vi.mock("@/lib/auth", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/auth")>(), getUser: vi.fn() }));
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
    vi.mocked(getUser).mockResolvedValue(null);
    expect((await get(id)).status).toBe(404);
    const signIn = async (id: string) => vi.mocked(getUser).mockResolvedValue({ ...(await loadAuthedUser(db, id))!, sessionId: "demo" });
    await signIn(teacher.userId);
    expect((await get(id)).status).toBe(404);
    await signIn(owner.userId);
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
      expect(doc.blocks.slice(0, 3).map(b => b.type)).toEqual(["stats", "heading", "paragraph"]);
      expect(doc.blocks.some(b => b.type === "page_break" || b.type === "chart" && b.rows.length < 3)).toBe(false);
      expect(doc.blocks.some(b => b.type === "table")).toBe(true);
      if (kind === "student") {
        expect(doc.blocks.some(b => b.type === "chart")).toBe(false);
        expect(JSON.stringify(doc.blocks)).toContain("overdue since");
      }
      if (kind === "teacher") expect(doc.blocks[3].type).toBe("chart");
      expect(doc.blocks.filter(b => b.type === "table" && !b.rows.length)).toEqual([]);
      expect(doc.blocks.filter(b => b.type === "paragraph" && b.text.includes("Not recorded")).length).toBeLessThanOrEqual(1);
    }
  });
  it("makes all four office templates from actual dataset references", async () => {
    const tool = toolByName("query_data")!;
    for (const [type, dataset] of Object.entries({ fee_reminders: "fees", attendance_register: "attendance", marksheet: "test_results", daily_receipts: "payments" })) {
      const results = new WorkResults();
      await tool.prepare({ ...ctx(owner), results }, tool.schema.parse({ dataset }));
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
  it("shares only released, completed tests with five or more distinct students", async () => {
    const [test] = (await db.select().from(exams)).filter(t => t.status === "published" && t.resultsPublishedAt && t.endsAt < new Date());
    const query = toolByName("query_data")!;
    const original = query.prepare;
    let count = 4;
    const spy = vi.spyOn(query, "prepare").mockImplementation(async (context, args) => {
      if ((args as { dataset: string }).dataset !== "test_results") return original(context, args);
      context.results!.add({ title: "Scores", basis: "", asOf: "", columns: [], source: { tool: "query_data", args: {} },
        rows: Array.from({ length: 5 }, (_, i) => ({ test_id: test.id, student_id: "s" + i % count, date: "2026-12-01", score: 7, maximum: 10 })) });
      return { kind: "answer" as const, model: {} };
    });
    const chart = async () => (await meeting(ctx(owner))).blocks.find(b => (b.type === "chart" || b.type === "table") && b.title === "Test results");
    try {
      expect(await chart()).toBeUndefined();
      count = 5;
      expect(await chart()).toMatchObject({ rows: [["Dec 2026", 70]] });
      await db.update(exams).set({ resultsPublishedAt: null }).where(eq(exams.id, test.id));
      expect(await chart()).toBeUndefined();
    } finally {
      spy.mockRestore();
      await db.update(exams).set({ resultsPublishedAt: test.resultsPublishedAt }).where(eq(exams.id, test.id));
    }
  });
  it("discards individual details and untrusted prose in a parents' meeting deck", async () => {
    const args = fileSpec.parse({ format: "pptx", title: "Private child", blocks: [{ type: "paragraph", text: "PRIVATE MARKS" }] });
    const userText = "make a ppt for the parents meeting";
    const card = await makeFile({ ...ctx(owner), userText }, args);
    const response = await download(db, owner, card.href.split("/").pop()!, false);
    const deck = unzipSync(new Uint8Array(await response!.arrayBuffer()));
    const xml = Object.keys(deck).filter(k => k.endsWith(".xml")).map(k => strFromU8(deck[k])).join("");
    expect(xml).not.toMatch(/Private child|PRIVATE MARKS|Demo Student|Aarav|Diya/);
    for (const s of ["agenda", "Attendance", "Test results", "Dates to remember", "How families can help"]) expect(xml).toContain(s);
    await expect(makeFile({ ...ctx(student), userText }, args)).rejects.toThrow();
  });
  it("reads staff test snapshots by title and ID and excludes answers unless requested", async () => {
    const tests = await listTests(db, teacher);
    const t = tests.find(t => t.questions > 0)!;
    const p = await loadPaper(ctx(teacher), { type: "questions", test: t.title });
    expect(p.questions).toHaveLength(t.questions);
    expect(p.questions.every(q => !q.solution)).toBe(true);
    const key = await loadPaper(ctx(teacher), { type: "questions", test: t.id, key_only: true });
    expect(key.questions.every(q => !!q.solution)).toBe(true);
    const pair = await makeFile({ ...ctx(teacher), userText: "paper with answer key" },
      { format: "pdf", title: "Paper", blocks: [{ type: "questions", test: t.id }] });
    if (!("answerKey" in pair)) throw Error("Missing separate key");
    expect(pair.answerKey.href).not.toBe(pair.href);
    expect(pair.answerKey.name).toMatch(/Answer key/);
    expect(await download(db, student, pair.answerKey.href.split("/").pop()!, false)).toBeNull();
    await expect(loadPaper(ctx(student), { type: "questions", test: t.id, with_answers: true })).rejects.toThrow();
  });
});
