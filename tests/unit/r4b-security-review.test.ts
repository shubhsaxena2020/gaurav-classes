/**
 * Independent security review of R4b (see docs/REVIEW-R4B-SECURITY.md).
 *
 * EVERY test in this file demonstrates a real defect and is EXPECTED TO FAIL against the reviewed code (commit 8a69df5).
 * Each asserts the behaviour the R4b doc promises or that safety requires. When a finding is fixed its test turns green.
 * Ids (F1, F2 ...) match the review document.
 */
import { describe, it, expect, beforeAll, afterEach } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import type { ChatLlm, ChatResult } from "@/server/ai/agent/llm";
import { runTurn } from "@/server/ai/agent/loop";
import { confirmPending } from "@/server/ai/agent/pending";
import { generateTest } from "@/server/ai/testgen/generate";
import { evalExpr, reviewFlags, type GeneratedQuestion } from "@/server/ai/testgen/checks";
import { getSheet, saveSheet } from "@/server/attendance";
import { todayIST } from "@/lib/money";

let db: DB;
let owner: Scope;
let adminGeeta: Scope;

async function scopeFor(id: string) {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("seed user missing");
  return makeScope(u);
}
const call = (name: string, args: unknown): ChatResult => ({ content: null, toolCalls: [{ id: `c${Math.random()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const say = (content: string): ChatResult => ({ content, toolCalls: [] });
function stub(...steps: ChatResult[]): ChatLlm & { seen: string[] } {
  const seen: string[] = [];
  let i = 0;
  return { name: "stub", model: "stub-1", seen, async chat(messages) { seen.push(messages.map((m) => ("content" in m ? (m.content ?? "") : "")).join("\n")); return steps[Math.min(i++, steps.length - 1)]; } };
}
const ctx = (scope: Scope, llm: ChatLlm) => ({ db, scope, ip: "127.0.0.1", llm, branchNames: "test" });
type Card = { type: "preview"; actionId: string; preview: { lines: { label: string; value: string }[] } };
const previewOf = (r: Awaited<ReturnType<typeof runTurn>>) => r.cards.find((c) => c.type === "preview") as Card;

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  for (const b of [DEMO_IDS.geeta, DEMO_IDS.kalyanpur, DEMO_IDS.kakadeo]) await setSwitch(db, owner, b, "assistant", true);
  await setSwitch(db, owner, DEMO_IDS.geeta, "test_generator", true); // ONLY Geeta Nagar has the generator on
}, 120_000);
afterEach(() => {
  delete process.env.AI_AGENT_DISABLED;
});

describe("F1: Confirm ignores the kill switch and the per-branch switch", () => {
  it("AI_AGENT_DISABLED=1 stops a confirmation issued before the switch was thrown", async () => {
    const r = await runTurn(ctx(adminGeeta, stub(call("add_student", { name: "Kill Switch One", phone: "9000071001", branch: "Geeta Nagar" }))), "add student Kill Switch One");
    const card = previewOf(r);
    process.env.AI_AGENT_DISABLED = "1";
    const out = await confirmPending(db, adminGeeta, card.actionId);
    expect(out.ok).toBe(false);
    expect(await db.select().from(s.students).where(eq(s.students.phone, "9000071001"))).toHaveLength(0);
  });

  it("switching the assistant off for the branch stops a pending confirmation", async () => {
    const r = await runTurn(ctx(adminGeeta, stub(call("add_student", { name: "Branch Switch One", phone: "9000071002", branch: "Geeta Nagar" }))), "add student Branch Switch One");
    const card = previewOf(r);
    await setSwitch(db, owner, DEMO_IDS.geeta, "assistant", false);
    let out;
    try {
      out = await confirmPending(db, adminGeeta, card.actionId);
    } finally {
      await setSwitch(db, owner, DEMO_IDS.geeta, "assistant", true);
    }
    expect(out.ok).toBe(false);
    expect(await db.select().from(s.students).where(eq(s.students.phone, "9000071002"))).toHaveLength(0);
  });
});

describe("F2: generator web search runs before the kill switch / branch switch / hourly cap are checked", () => {
  it("with AI_AGENT_DISABLED=1 the Firecrawl search must not be called and nothing must be stored", async () => {
    process.env.AI_AGENT_DISABLED = "1";
    let searched = 0;
    const search = { name: "spy", async search() { searched++; return [{ url: "https://example.test/p", title: "Paper", text: "1. What is 2+2?\n(a) 3 (b) 4 (c) 5 (d) 6\n".repeat(10) }]; } };
    const before = (await db.select().from(s.aiSourceDocs)).length;
    await expect(generateTest({ db, scope: owner, ip: "", llm: stub(say("[]")), search }, { batchId: DEMO_IDS.batchGnMaths10, exam: "SSC", subject: "", useWeb: true } as never)).rejects.toThrow();
    expect(searched).toBe(0);
    expect((await db.select().from(s.aiSourceDocs)).length).toBe(before);
  });
});

describe("F3: the per-branch switch is not tied to the branch whose data is used", () => {
  it("test_generator is ON only for Geeta Nagar; generating for a Kakadeo batch must not reach the model", async () => {
    const llm = stub(say("[]"));
    await expect(generateTest({ db, scope: owner, ip: "", llm }, { batchId: DEMO_IDS.batchKdBank, exam: "SSC", subject: "" } as never)).rejects.toThrow(/switched off/);
    expect(llm.seen).toHaveLength(0);
  });
});

describe("F4: a confirmed write can carry fields the preview never showed", () => {
  it("record_fee: the note and reference that will be stored on the receipt appear on the preview", async () => {
    const r = await runTurn(ctx(adminGeeta, stub(call("record_fee", { student: "Aarav", amountRupees: 100, mode: "upi", reference: "UTR99887766", note: "waived late fee as agreed" }))), "Aarav 100 upi");
    const card = previewOf(r);
    expect(card).toBeDefined();
    const shown = JSON.stringify(card.preview.lines);
    expect(shown).toContain("waived late fee as agreed");
    expect(shown).toContain("UTR99887766");
  });

  it("generate_test: a web search (useWeb) that the model switched on is visible on the preview", async () => {
    const [b] = await db.select({ name: s.batches.name }).from(s.batches).where(eq(s.batches.id, DEMO_IDS.batchGnMaths10));
    const r = await runTurn(ctx(owner, stub(call("generate_test", { batch: b.name, exam: "SSC", subject: "Quantitative Aptitude", count: 5, useWeb: true }))), `make a test for ${b.name}`);
    const card = previewOf(r);
    expect(card).toBeDefined();
    expect(JSON.stringify(card.preview.lines).toLowerCase()).toMatch(/web|online/);
  });
});

describe("F5: stale attendance preview silently reverts a colleague's later change", () => {
  it("Confirm must not undo an absence saved by someone else after the preview was drawn", async () => {
    const date = todayIST();
    const batch = DEMO_IDS.batchGnFoundation9;
    const r = await runTurn(ctx(adminGeeta, stub(call("mark_attendance", { batch: "Class 9 Foundation", absent: ["Demo Pupil 07"], date }))), "mark Demo Pupil 07 absent in Class 9 Foundation");
    const card = previewOf(r);
    expect(card).toBeDefined();
    // a colleague saves Demo Pupil 20 absent from the normal screen while the preview waits
    const sheet = await getSheet(db, adminGeeta, batch, date);
    const p20 = sheet.rows.find((x) => x.name === "Demo Pupil 20")!;
    await saveSheet(db, adminGeeta, batch, date, { absentIds: [p20.studentId], lateIds: [] });
    expect(await confirmPending(db, adminGeeta, card.actionId)).toMatchObject({ ok: true });
    const after = await getSheet(db, adminGeeta, batch, date);
    expect(after.rows.find((x) => x.name === "Demo Pupil 20")!.status).toBe("absent");
  });
});

describe("F6: add_student + enrol is not atomic", () => {
  it("when the enrolment step fails at Confirm, the student row must not be left behind", async () => {
    const r = await runTurn(ctx(adminGeeta, stub(call("add_student", { name: "Half Done Person", phone: "9000071006", batch: "Class 9 Foundation" }))), "add Half Done Person to Class 9 Foundation");
    const card = previewOf(r);
    expect(card).toBeDefined();
    await db.update(s.batches).set({ active: false }).where(eq(s.batches.id, DEMO_IDS.batchGnFoundation9)); // closed between preview and Confirm
    let out;
    try {
      out = await confirmPending(db, adminGeeta, card.actionId);
    } finally {
      await db.update(s.batches).set({ active: true }).where(eq(s.batches.id, DEMO_IDS.batchGnFoundation9));
    }
    expect(out.ok).toBe(false);
    expect(await db.select().from(s.students).where(eq(s.students.phone, "9000071006"))).toHaveLength(0);
  });
});

describe("F7: the logged prompt keeps student names", () => {
  it("ai_calls.prompt must not contain a student's name that a read tool returned (R4b doc: names are scrubbed)", async () => {
    const [diya] = await db.select().from(s.students).where(eq(s.students.id, DEMO_IDS.stuDiya));
    await runTurn(ctx(adminGeeta, stub(call("find_students", { query: diya.name }), say("done"))), "look up a student");
    const rows = await db.select().from(s.aiCalls).where(and(eq(s.aiCalls.userId, adminGeeta.userId), eq(s.aiCalls.feature, "assistant")));
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.some((x) => x.prompt.includes(diya.name))).toBe(false);
  });
});

describe("F8: generator numeric checks can be defeated by an unbounded tolerance", () => {
  const q = { type: "numeric", body: "A train covers 120 km in 3 hours. Speed in km/h?", options: [], numericAnswer: 40, tolerance: 1_000_000, explanation: "120/3", topic: "speed", difficulty: "easy", difficultyReason: "One division, easy.", calc: "120/3", basedOn: [] } as unknown as GeneratedQuestion;
  it("a solver value of 99999 against a key of 40 is flagged even when the model set a huge tolerance", () => {
    expect(reviewFlags(q, { id: "q1", choice: null, value: 99999 }).length).toBeGreaterThan(0);
  });
});

describe("F9: calc parser precedence", () => {
  it("-2^2 is -4 (the exponent binds tighter than the sign)", () => {
    expect(evalExpr("-2^2")).toBe(-4);
  });
});
