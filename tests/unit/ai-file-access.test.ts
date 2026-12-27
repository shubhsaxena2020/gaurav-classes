import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { agentWork } from "@/db/schema";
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
  it("reads staff test snapshots by title and ID and excludes answers unless requested", async () => {
    const tests = await listTests(db, teacher);
    const t = tests.find(t => t.questions > 0)!;
    const p = await loadPaper(ctx(teacher), { type: "questions", test: t.title });
    expect(p.questions).toHaveLength(t.questions);
    expect(p.questions.every(q => !q.solution)).toBe(true);
    const key = await loadPaper(ctx(teacher), { type: "questions", test: t.id, key_only: true });
    expect(key.questions.every(q => !!q.solution)).toBe(true);
    await expect(loadPaper(ctx(student), { type: "questions", test: t.id, with_answers: true })).rejects.toThrow();
  });
});
