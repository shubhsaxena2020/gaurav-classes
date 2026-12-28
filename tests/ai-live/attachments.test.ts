import { afterEach, describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import { eq, sql } from "drizzle-orm";
import { agentWork, aiChatMessages } from "@/db/schema";
import { paperId } from "@/db/exam-config";
import { viewerContext } from "@/server/access";
import { startAttempt } from "@/server/tests";
import { parseAttachment, saveAttachment } from "@/server/ai/agent/files";
import { runTurn } from "@/server/ai/agent/loop";
import { toolByName, type ToolCtx } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";
import { sample, changes } from "../../scripts/ai-eval/round-facts";
import { documents } from "../../scripts/ai-eval/fixtures/attachments";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe("file formats", () => {
  it("reads by content, preserves sheet order and ignores formulas including cached values", async () => {
    const doc = await parseAttachment(new File([await documents.xlsx().arrayBuffer()], "wrong.txt"));
    expect(doc.kind).toBe("xlsx");
    expect(doc.parts?.map(p => p.label)).toEqual(["Sheet 1 · Science", "Sheet 2 · Arts"]);
    expect(doc.parts?.[0].grid?.[1]).toEqual(["Botany", "163", "", "[formula omitted]"]);
    expect(doc.text).not.toMatch(/999|876/);
    expect((await parseAttachment(documents.docx())).parts?.[1].grid?.[1]).toEqual(["Compasses", "135"]);
    expect((await parseAttachment(documents.pptx())).parts?.[1].text).toContain("Juniper");
    expect((await parseAttachment(await documents.pdf())).parts?.[1].text).toContain("seventeen");
  });
  it("refuses damaged archives, macro payloads, oversized files and broken CSV", async () => {
    for (const f of [new File(["bad"], "paper.docx"), new File(['a,b\n"open,3'], "open.csv"),
      new File([new Uint8Array(zipSync({ "word/document.xml": strToU8("<w:document>bad</w:document>"), "word/vbaProject.bin": strToU8("macro") }))], "bad.docx"),
      new File([new Uint8Array(5242881)], "huge.txt")]) await expect(parseAttachment(f)).rejects.toThrow();
    const zip = new Uint8Array(await documents.docx().arrayBuffer());
    const directory = Buffer.from(zip).indexOf("PK\x01\x02");
    new DataView(zip.buffer).setUint32(directory + 24, 90000000, true);
    await expect(parseAttachment(new File([zip], "huge.docx"))).rejects.toThrow("expands");
  });
  it.each(["jpeg", "photo", "webp"] as const)("decodes and normalizes %s", async key => {
    expect((await parseAttachment(await documents[key]())).image).toMatch(/^\/9j/);
  });
});

it("scopes file history, stores typed tables, prepares one preview and blocks active attempts", async () => {
  const { db, scopes } = await sample();
  const ctx: ToolCtx = { db, scope: scopes.owner, now: new Date(), ip: "127.0.0.1", results: new WorkResults(), userText: "Read the list" };
  const read = toolByName("read_attachment")!;
  const upload = async (file: File) => (await saveAttachment(db, ctx.scope, file)).id;
  const id = await upload(documents.csv());
  ctx.attachments = [id];
  await read.prepare(ctx, {});
  expect(ctx.results!.get("R1")?.columns.map(c => c.type)).toEqual(["text", "number", "percent", "date"]);
  expect(ctx.results!.get("R1")?.rows[0]).toEqual({ c1: "Indigo, East", c2: 152, c3: 75, c4: "2026-12-04" });
  expect(await toolByName("make_chart")!.prepare(ctx, { ref: "R1", kind: "bar", label: "c1", values: ["c2"] }))
    .toMatchObject({ card: { type: "chart", series: [{ values: [152, 321] }] } });
  expect(await toolByName("calculate")!.prepare(ctx, { operation: "sum", values: [{ ref: "R1", column: "c2" }] }))
    .toMatchObject({ model: { value: 473 } });
  expect(await toolByName("make_file")!.prepare(ctx, { format: "xlsx", title: "Team results", blocks: [{ type: "table", ref: "R1" }] }))
    .toMatchObject({ card: { type: "file", format: "xlsx", bytes: expect.any(Number) } });
  await expect(read.prepare({ ...ctx, scope: scopes.teacher }, {})).rejects.toThrow("Attach");
  await expect(read.prepare({ ...ctx, scope: { ...ctx.scope, all: false, branchIds: [crypto.randomUUID()] } }, {})).rejects.toThrow("Attach");
  await db.insert(aiChatMessages).values({ userId: ctx.scope.userId, role: "user", content: "Read", cards: [{ attachments: [id] }] });
  await read.prepare({ ...ctx, attachments: [] }, { file: "teams.csv" });
  await db.update(agentWork).set({ createdAt: sql`now() - interval '2 hours'` }).where(eq(agentWork.id, id));
  await expect(read.prepare(ctx, {})).rejects.toThrow("Attach");
  ctx.attachments = [await upload(documents.long())];
  expect(JSON.stringify(await read.prepare(ctx, { question: "observatory" }))).toContain("violet pendulum");
  ctx.attachments = [await upload(documents.docx())];
  await read.prepare(ctx, {});
  expect(ctx.results!.get("R3")?.rows[0].c2).toBe(135);
  const before = await changes(db);
  const events: unknown[] = [];
  ctx.emit = e => events.push(e);
  ctx.userText = "Add these students from the attached list";
  const preview = toolByName("preview_attached_students")!;
  ctx.attachments = [await upload(documents.missing())];
  await read.prepare(ctx, {});
  expect(JSON.stringify(await preview.prepare(ctx, { ref: "R4" }))).toContain("Check mobile");
  expect(events).toHaveLength(0);
  ctx.attachments = [await upload(documents.valid())];
  await read.prepare(ctx, {});
  const proposal = await preview.prepare(ctx, { ref: "R5" });
  const list = ctx.results!.get("R5")!;
  const long = ctx.results!.add({ ...list, rows: Array.from({ length: 63 }, () => list.rows[0]) });
  const redirect = await preview.prepare({ ...ctx }, { ref: long.ref });
  expect(redirect).toMatchObject({ summary: expect.stringContaining("63"), card: { href: "/imports" } });
  expect(JSON.stringify(events)).toContain(list.title);
  expect(events, JSON.stringify(proposal)).toMatchObject([{ type: "card", card: { type: "preview", tool: "do_action", preview: { lines: [{}, {}] } } }]);
  expect(await changes(db)).toBe(before);

  vi.stubEnv("AI_BASE_URL", "http://127.0.0.1:20128/v1").stubEnv("AI_API_KEY", "test").stubEnv("AI_MODEL", "demo");
  const fetcher = vi.fn(async () => Response.json({ choices: [{ message: { content: "731 + 46 = ? [unclear]" } }] }));
  vi.stubGlobal("fetch", fetcher);
  ctx.attachments = [await upload(await documents.scan())];
  expect(JSON.stringify(await read.prepare(ctx, {}))).toContain("Figures read from the picture");
  expect(fetcher).toHaveBeenCalledTimes(1);
  const scope = scopes.student;
  const studentPhoto = (await saveAttachment(db, scope, await documents.photo())).id;
  fetcher.mockImplementationOnce(async () => Response.json({ choices: [{ message: { content: "731 + 46 = ?" } }] }));
  const worked = await read.prepare({ ...ctx, scope, attachments: [studentPhoto], userText: "Can you help?" }, { purpose: "solve" });
  await expect(read.prepare({ ...ctx, scope, attachments: [studentPhoto] }, { purpose: "preview_test" })).rejects.toThrow();
  expect(JSON.stringify(worked)).toContain("731 + 46");
  expect(JSON.stringify(worked)).not.toContain("checkedWorking");
  expect(events).toHaveLength(1);
  const student = await viewerContext(db, { id: scope.userId, role: scope.role });
  await startAttempt(db, student!, paperId(0,2));
  const chat = vi.fn();
  for (const f of [await documents.photo(), documents.maths()]) {
    const attachments = [(await saveAttachment(db, scope, f)).id];
    const question = "Solve this study question";
    const blocked = await runTurn({ ...ctx, scope, attachments, llm: { name: "test", model: "test", chat } }, question, () => {});
    expect(blocked.text).toMatch(/paused while your test is running/i);
    await expect(read.prepare({ ...ctx, scope, attachments, userText: question }, {})).rejects.toThrow(/paused while your test is running/i);
  }
  expect(chat).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledTimes(2);
}, 90000);
