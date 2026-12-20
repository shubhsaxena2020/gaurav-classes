/**
 * WP-06b round 4 (docs/harness/WP-06B-CODEX-RECHECK.md, "Round 4 fixes"). Each test fails on 1a6aa40 (the round-3 head).
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createTestDb, schema, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { Boundary } from "@/server/ai/boundary";
import type { ChatLlm, ChatResult } from "@/server/ai/agent/llm";
import { clearHistory, resolveChoice, runTurn } from "@/server/ai/agent/loop";
import { advanceCard, cancelPending } from "@/server/ai/agent/pending";
import { ensureAssistantRev } from "@/server/ai/agent/lifecycle";
import { TurnGuard } from "@/server/ai/agent/guard";
import { afterChoice, liveAssistant, type Msg } from "@/components/assistant-state";
import { confirmCurrent } from "../confirm-current";

const say = (content: string): ChatResult => ({ content, toolCalls: [] });
const call = (name: string, args: unknown): ChatResult => ({ content: null, toolCalls: [{ id: `c${Math.random()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const stub = (...steps: ChatResult[]): ChatLlm => {
  let i = 0;
  return { name: "stub", model: "stub-1", async chat() { return steps[Math.min(i++, steps.length - 1)]; } };
};
type Card = { actionId: string; tool: string; rev: string; preview: { lines: { label: string; value: string }[]; warnings?: string[] } };

let db: DB;
let owner: Scope;
let adminGeeta: Scope;
const scopeFor = async (id: string) => makeScope((await loadAuthedUser(db, id))!);
const ctx = (scope: Scope, llm: ChatLlm, branchNames: string | string[] = "test") => ({ db, scope, ip: "127.0.0.1", llm, branchNames });
const cardOf = (r: Awaited<ReturnType<typeof runTurn>>) => r.cards.find((c) => c.type === "preview") as Card | undefined;
const rowOf = async (id: string) => (await db.select().from(s.aiPendingActions).where(eq(s.aiPendingActions.id, id)))[0];
const clean = () => db.update(s.students).set({ school: "" }).where(eq(s.students.id, DEMO_IDS.stuAarav));
const prepFee = async (rupees: number) => {
  await clean();
  return cardOf(await runTurn(ctx(adminGeeta, stub(call("record_fee", { student: "Aarav", amountRupees: rupees, mode: "cash" }))), `record ${rupees} rupees cash for Aarav`))!;
};
const logged = () => {
  const seen: string[] = [];
  const l = drizzle((db as unknown as { $client: never }).$client, { schema, logger: { logQuery: (q: string) => void seen.push(q.toLowerCase()) } }) as unknown as DB;
  return { seen, l };
};
const lastRows = async () => db.select().from(s.aiChatMessages).where(eq(s.aiChatMessages.userId, adminGeeta.userId)).orderBy(desc(s.aiChatMessages.createdAt));
type Seed = { role: "user" | "assistant"; content: string; tainted?: boolean; cards?: unknown[] };
const choices = (options: string[], lineage = { tainted: false, tool: null as string | null }) => ({ type: "choices", question: "Which?", options, choiceId: randomUUID(), lineage });
/** Chat rows in time order, ending one second ago. */
const seed = async (rows: Seed[]) => {
  await ensureAssistantRev(db, adminGeeta.userId);
  await db.delete(s.aiChatMessages).where(eq(s.aiChatMessages.userId, adminGeeta.userId));
  const base = Date.now() - 60_000;
  for (const [i, r] of rows.entries()) await db.insert(s.aiChatMessages).values({ userId: adminGeeta.userId, role: r.role, content: r.content, tainted: r.tainted ?? false, cards: (r.cards ?? []) as never, createdAt: new Date(base + i * 1000) });
};
const PICKED = (id = randomUUID()) => [{ type: "picked", choiceId: id }];

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  for (const b of [DEMO_IDS.geeta, DEMO_IDS.kalyanpur, DEMO_IDS.kakadeo]) await setSwitch(db, owner, b, "assistant", true);
});
afterEach(async () => {
  await db.delete(s.aiCalls);
});

const NOW = new Date("2026-12-20T06:00:00Z");
const feeProblem = (corpus: string, extra: Record<string, unknown> = {}) =>
  new TurnGuard("branch_admin", "x", new Boundary({ names: [] }), { tainted: true, corpus }).carryProblem("record_fee", { studentName: "Aarav", amountPaise: 7700, mode: "cash", receivedOn: "2026-12-20", reference: "", ...extra }, NOW);

describe("1. N1: grouped amounts still ground after punctuation", () => {
  const amt = (corpus: string, rupees: number) => feeProblem(corpus, { amountPaise: rupees * 100 });
  it("a comma before the number does not stop its grouping from counting", () => {
    expect(amt("cash,1,000 for Aarav", 1000)).toBeNull();
    expect(amt("amount:1,00,000 cash Aarav", 100000)).toBeNull();
    expect(amt("(10,000) cash Aarav", 10000)).toBeNull();
  });
  it("malformed groupings stay separate", () => {
    expect(amt("batch 5,1,000 cash Aarav", 1000)).toBe("carried_taint");
    expect(amt("cash,12,50 Aarav", 1250)).toBe("carried_taint");
    expect(amt("cash,1,0000 Aarav", 10000)).toBe("carried_taint");
  });
});

describe("2. #10 every writer of running/confirmed goes through the origin guard", () => {
  it("no code sets status running or confirmed except advanceCard", () => {
    for (const f of ["src/server/ai/agent/pending.ts", "src/server/ai/agent/lifecycle.ts", "src/server/ai/agent/loop.ts"]) {
      expect(readFileSync(f, "utf8")).not.toMatch(/\.set\(\{\s*status:\s*"(confirmed|running)"/);
    }
  });
  it("advanceCard also advances a running card, and still refuses one with no origin", async () => {
    const card = await prepFee(81);
    await db.update(s.aiPendingActions).set({ status: "running" }).where(eq(s.aiPendingActions.id, card.actionId));
    expect(await advanceCard(db, card.actionId, { status: "confirmed", result: {} })).toBe(false);
    expect(await advanceCard(db, card.actionId, { status: "confirmed", result: {} }, ["running"])).toBe(true);
    const card2 = await prepFee(82);
    await db.update(s.aiPendingActions).set({ status: "running", origin: null }).where(eq(s.aiPendingActions.id, card2.actionId));
    expect(await advanceCard(db, card2.actionId, { status: "confirmed", result: {} }, ["running"])).toBe(false);
    await db.update(s.aiPendingActions).set({ status: "failed" }).where(eq(s.aiPendingActions.id, card2.actionId));
  });
  it("clearing the history does not null the origin of a running card", async () => {
    const card = await prepFee(83);
    await db.update(s.aiPendingActions).set({ status: "running" }).where(eq(s.aiPendingActions.id, card.actionId));
    await clearHistory(db, adminGeeta.userId);
    const row = await rowOf(card.actionId);
    expect(row.status).toBe("running");
    expect(row.origin).not.toBeNull();
    await db.update(s.aiPendingActions).set({ status: "failed" }).where(eq(s.aiPendingActions.id, card.actionId));
  });
});

describe("3. #4 choice lineage", () => {
  it("the request behind a choice is the typed one, never a stored label, across successive clarifications", async () => {
    const c1 = choices(["Class 9 Foundation"]);
    const c2 = choices(["Aarav"]);
    await seed([
      { role: "user", content: "record 77 rupees cash please" },
      { role: "assistant", content: "Which batch?", cards: [c1], tainted: true },
      { role: "user", content: "Class 9 Foundation", tainted: true, cards: PICKED(c1.choiceId) },
      { role: "assistant", content: "Which student?", cards: [c2], tainted: true },
    ]);
    const r = await resolveChoice(db, adminGeeta.userId, { id: c2.choiceId, index: 0 });
    expect(r?.request).toBe("record 77 rupees cash please");
    await seed([
      { role: "user", content: "Class 9 Foundation", tainted: true },
      { role: "assistant", content: "Which student?", cards: [c2], tainted: true },
    ]);
    expect((await resolveChoice(db, adminGeeta.userId, { id: c2.choiceId, index: 0 }))?.request).toBe("");
  });
  it("a clicked label of a tainted question is not typed text: it cannot ground the write", async () => {
    const c = choices(["Aarav"], { tainted: true, tool: "record_fee" });
    await seed([{ role: "user", content: "record 77 rupees cash please" }, { role: "assistant", content: "Which student?", cards: [c], tainted: true }]);
    await clean();
    const r = await runTurn(ctx(adminGeeta, stub(call("record_fee", { student: "Aarav", amountRupees: 77, mode: "cash" }))), "", { id: c.choiceId, index: 0 });
    expect(cardOf(r)).toBeUndefined();
  });
  it("a clean model question: its label may ground the write, but is not shown as typed by you", async () => {
    const c = choices(["cash", "upi"]);
    await seed([{ role: "user", content: "record 77 rupees for Aarav" }, { role: "assistant", content: "How was it paid?", cards: [c] }]);
    await clean();
    const r = await runTurn(ctx(adminGeeta, stub(call("record_fee", { student: "Aarav", amountRupees: 77, mode: "cash" }))), "", { id: c.choiceId, index: 0 });
    const card = cardOf(r);
    expect(card).toBeDefined();
    const prov = ((await rowOf(card!.actionId)).origin as { provenance: { fields: Record<string, string> } }).provenance;
    expect(prov.fields.mode).not.toBe("you");
    expect(prov.fields.amountPaise).toBe("you");
  });
  it("the user row of a click is stored with a marker, and is not returned to the chat as a card", async () => {
    const c = choices(["cash", "upi"]);
    await seed([{ role: "user", content: "record 78 rupees for Aarav" }, { role: "assistant", content: "How was it paid?", cards: [c] }]);
    await runTurn(ctx(adminGeeta, stub(say("Noted."))), "", { id: c.choiceId, index: 1 });
    const u = (await lastRows()).find((r) => r.role === "user")!;
    expect((u.cards as { type: string }[]).map((x) => x.type)).toEqual(["picked"]);
    const { chatHistory } = await import("@/server/ai/agent/loop");
    const h = await chatHistory(db, adminGeeta.userId);
    expect(h.filter((m) => m.role === "user").every((m) => m.cards.length === 0)).toBe(true);
  });
  it("a new clarification after a tainted turn inherits the taint", async () => {
    await seed([{ role: "user", content: "who is Aarav" }, { role: "assistant", content: "A student.", tainted: true }]);
    await runTurn(ctx(adminGeeta, stub(call("ask_user", { question: "How was it paid?", options: ["cash", "upi"] }))), "record 31 rupees for Aarav");
    const a = (await lastRows()).find((r) => r.role === "assistant")!;
    const c = (a.cards as { type: string; lineage: { tainted: boolean } }[]).find((x) => x.type === "choices")!;
    expect(c.lineage.tainted).toBe(true);
  });
});

describe("4. #9 attribution", () => {
  it("a refresh that changes no shown value adds no records badge", async () => {
    const card = await prepFee(84);
    const enrId = ((await rowOf(card.actionId)).payload as { enrolmentId: string }).enrolmentId;
    await db.update(s.enrolments).set({ status: "completed" }).where(eq(s.enrolments.id, enrId));
    const out = await confirmCurrent(db, adminGeeta, card.actionId);
    await db.update(s.enrolments).set({ status: "active" }).where(eq(s.enrolments.id, enrId));
    expect(out.ok).toBe(false);
    expect(!out.ok && out.refreshed).toBeTruthy();
    expect(!out.ok && out.refreshed?.provenance?.badges.join()).not.toMatch(/records/);
  });
});

describe("5. #4 unlisted acknowledgements", () => {
  it("an empty choices card does not let the next typed reply borrow the earlier request", async () => {
    await seed([
      { role: "user", content: "record 77 rupees cash for Aarav" },
      { role: "assistant", content: "Anything else?", tainted: true, cards: [choices([])] },
    ]);
    await clean();
    const r = await runTurn(ctx(adminGeeta, stub(call("record_fee", { student: "Aarav", amountRupees: 77, mode: "cash" }))), "yes");
    expect(cardOf(r)).toBeUndefined();
  });
  it("Hinglish and other short acknowledgements are bare acknowledgements even after buttons", async () => {
    await seed([
      { role: "user", content: "record 77 rupees cash for Aarav" },
      { role: "assistant", content: "Which?", tainted: true, cards: [choices(["Aarav Sharma"])] },
    ]);
    await clean();
    const r = await runTurn(ctx(adminGeeta, stub(call("record_fee", { student: "Aarav", amountRupees: 77, mode: "cash" }))), "haan theek hai");
    expect(cardOf(r)).toBeUndefined();
  });
});

describe("6. #4 dates, batches and references", () => {
  it("unrelated numbers do not ground a day and month; a real date expression does", () => {
    const d = { receivedOn: "2026-03-05" };
    const base = "record 77 rupees cash for Aarav";
    expect(feeProblem(`${base}, receipt 5 and batch 3`, d)).toBe("carried_taint");
    for (const e of ["on 5 march", "on 5th Mar", "on march 5", "dated 5/3", "dated 05-03-2026", "on 5 march 2026"]) expect(feeProblem(`${base} ${e}`, d)).toBeNull();
  });
  it("a typed year must match, and a year-less date must be this year (or the last one if it is still ahead)", () => {
    const base = "record 77 rupees cash for Aarav";
    expect(feeProblem(`${base} on 5 march 2025`, { receivedOn: "2026-03-05" })).toBe("carried_taint");
    expect(feeProblem(`${base} on 5 march`, { receivedOn: "2019-03-05" })).toBe("carried_taint");
    expect(feeProblem(`${base} on 25 december`, { receivedOn: "2025-12-25" })).toBeNull();
  });
  it("a batch needs its whole name, and a reference its whole text", () => {
    const att = (corpus: string) => new TurnGuard("branch_admin", "x", new Boundary({ names: [] }), { tainted: true, corpus }).carryProblem("mark_attendance", { changes: [{ name: "Aarav" }], batchName: "Class 10 Maths Morning", date: "2026-12-20" }, NOW);
    expect(att("mark Aarav present in class")).toBe("carried_taint");
    expect(att("mark Aarav present in Class 10 Maths Morning")).toBeNull();
    expect(feeProblem("record 77 rupees cash for Aarav ref upi", { reference: "UPI 998877 AB" })).toBe("carried_taint");
    // round 8: a spaced reference is ambiguous, so it is asked about; the same reference without spaces grounds
    expect(feeProblem("record 77 rupees cash for Aarav ref UPI 998877 AB", { reference: "UPI 998877 AB" })).toBe("carried_taint");
    expect(feeProblem("record 77 rupees cash for Aarav ref UPI-998877-AB", { reference: "UPI-998877-AB" })).toBeNull();
  });
});

describe("7. #4 a failed choice (an { error } result) is a failure in the UI state", () => {
  const A: Msg = { id: "a1", role: "assistant", content: "Which?", cards: [{ type: "choices", question: "Which?", options: ["x"], choiceId: "c", lineage: { tainted: false, tool: null } }] };
  const ids = { user: "u2", assistant: "a2" };
  it("echoes no label and keeps the earlier buttons live", () => {
    const out = afterChoice([A], { text: "You are signed out.", cards: [], error: "You are signed out." }, "x", ids);
    expect(out.map((m) => m.role)).toEqual(["assistant", "assistant"]);
    expect(liveAssistant(out)).toBe(A);
  });
});

describe("8. additional", () => {
  it("(a) Confirm takes the shared switch lock before any row lock", async () => {
    const card = await prepFee(85);
    const a = logged();
    const out = await confirmCurrent(a.l, adminGeeta, card.actionId);
    expect(out.ok).toBe(true);
    const lock = a.seen.findIndex((q) => /pg_advisory_xact_lock_shared/.test(q));
    const row = a.seen.findIndex((q) => /for (update|share)/.test(q));
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(lock).toBeLessThan(row);
  });
  it("(b) a null or malformed card entry in a stored chat does not roll back a cancellation", async () => {
    const card = await prepFee(86);
    await db.execute(sql`update ai_chat_messages set cards = cards || '[null, 5, "x"]'::jsonb where user_id = ${adminGeeta.userId} and cards @> ${JSON.stringify([{ type: "preview", actionId: card.actionId }])}::jsonb`);
    await expect(cancelPending(db, adminGeeta, card.actionId)).resolves.toBe(true);
    expect((await rowOf(card.actionId)).status).toBe("cancelled");
  });
  it("(c) successive clean clarifications keep the request's typed text for grounding", async () => {
    const c1 = choices(["Aarav"]);
    const c2 = choices(["cash", "upi"]);
    await seed([
      { role: "user", content: "record 77 rupees for Aarav" },
      { role: "assistant", content: "Which?", cards: [c1] },
      { role: "user", content: "Aarav", cards: PICKED(c1.choiceId) },
      { role: "assistant", content: "How paid?", cards: [c2] },
    ]);
    await clean();
    const r = await runTurn(ctx(adminGeeta, stub(call("record_fee", { student: "Aarav", amountRupees: 77, mode: "cash" }))), "", { id: c2.choiceId, index: 0 });
    expect(cardOf(r)).toBeDefined();
  });
});
