/**
 * WP-06b round 5 (docs/harness/WP-06B-CODEX-RECHECK.md, "Round 5 fixes"). Each behavioural test fails on 9459630 (the round-4 head).
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createTestDb, schema, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { Boundary } from "@/server/ai/boundary";
import type { ChatLlm, ChatResult } from "@/server/ai/agent/llm";
import { resolveChoice, runTurn } from "@/server/ai/agent/loop";
import { ensureAssistantRev } from "@/server/ai/agent/lifecycle";
import { TurnGuard } from "@/server/ai/agent/guard";
import { runRetention } from "@/server/retention";
import { scriptedLlm } from "@/server/ai/agent/scripted";
import { confirmCurrent } from "../confirm-current";

const say = (content: string): ChatResult => ({ content, toolCalls: [] });
const call = (name: string, args: unknown): ChatResult => ({ content: null, toolCalls: [{ id: `c${Math.random()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const stub = (...steps: ChatResult[]): ChatLlm => {
  let i = 0;
  return { name: "stub", model: "stub-1", async chat() { return steps[Math.min(i++, steps.length - 1)]; } };
};
type Card = { actionId: string; tool: string; rev: string };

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
const seed = async (rows: Seed[]) => {
  await ensureAssistantRev(db, adminGeeta.userId);
  await db.delete(s.aiChatMessages).where(eq(s.aiChatMessages.userId, adminGeeta.userId));
  const base = Date.now() - 3_600_000;
  for (const [i, r] of rows.entries()) await db.insert(s.aiChatMessages).values({ userId: adminGeeta.userId, role: r.role, content: r.content, tainted: r.tainted ?? false, cards: (r.cards ?? []) as never, createdAt: new Date(base + i * 1000) });
};
const PICKED = (id: string) => [{ type: "picked", choiceId: id }];
/** typed request, then `pairs` of (question with one button, press), then the question that is being answered */
const chain = (pairs: number, typed = "record 77 rupees for Aarav") => {
  const rows: Seed[] = [{ role: "user", content: typed, cards: [{ type: "typed" }] }]; // Round 6: a typed message is marked, so one at the edge of the window is known to be typed
  for (let k = 0; k < pairs; k++) {
    const c = choices([`opt${k}`]);
    rows.push({ role: "assistant", content: "Which?", cards: [c] }, { role: "user", content: `opt${k}`, cards: PICKED(c.choiceId) });
  }
  const last = choices(["cash", "upi"]);
  rows.push({ role: "assistant", content: "How paid?", cards: [last] });
  return { rows, last };
};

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
const attProblem = (corpus: string, batchName: string) =>
  new TurnGuard("branch_admin", "x", new Boundary({ names: [] }), { tainted: true, corpus }).carryProblem("mark_attendance", { changes: [{ name: "Aarav" }], batchName, date: "2026-12-20" }, NOW);
const BASE = "record 77 rupees cash for Aarav";

describe("1. a running or unknown card is never cleared or scrubbed by retention or by a settlement", () => {
  it("retention leaves the origin and payload of a running or unknown card alone, and still scrubs a finished one", async () => {
    const run = await prepFee(91);
    const unk = await prepFee(92);
    const done = await prepFee(93);
    await db.update(s.aiPendingActions).set({ status: "running" }).where(eq(s.aiPendingActions.id, run.actionId));
    await db.update(s.aiPendingActions).set({ status: "unknown" }).where(eq(s.aiPendingActions.id, unk.actionId));
    await db.update(s.aiPendingActions).set({ status: "failed" }).where(eq(s.aiPendingActions.id, done.actionId));
    await runRetention(db);
    for (const c of [run, unk]) {
      const r = await rowOf(c.actionId);
      expect(r.origin).not.toBeNull();
      expect(r.payload).not.toEqual({});
    }
    expect((await rowOf(done.actionId)).origin).toBeNull();
    await db.update(s.aiPendingActions).set({ status: "failed" }).where(eq(s.aiPendingActions.id, run.actionId));
    await db.update(s.aiPendingActions).set({ status: "failed" }).where(eq(s.aiPendingActions.id, unk.actionId));
  });
  it("a settlement the card cannot take is not reported as success: the card is unknown and the person is told to check", async () => {
    await setSwitch(db, owner, DEMO_IDS.kakadeo, "test_generator", true);
    const [b] = await db.select({ name: s.batches.name }).from(s.batches).where(eq(s.batches.id, DEMO_IDS.batchKdBank));
    const card = cardOf(await runTurn(ctx(owner, stub(call("generate_test", { batch: b.name, count: 3 }))), `make a test for ${b.name}`))!;
    expect(card).toBeDefined();
    const inner = scriptedLlm();
    let hit = false;
    const losing: ChatLlm = { ...inner, async chat(...a: Parameters<ChatLlm["chat"]>) { if (!hit) { hit = true; await db.update(s.aiPendingActions).set({ origin: null }).where(eq(s.aiPendingActions.id, card.actionId)); } return inner.chat(...a); } };
    const out = await confirmCurrent(db, owner, card.actionId, { llm: losing });
    expect(out.ok).toBe(false);
    expect(!out.ok && out.error).toMatch(/could not be marked done|do not repeat/i);
    expect((await rowOf(card.actionId)).status).toBe("unknown");
  });
  it("a long-quiet outside run is shown as unknown by the reconciler, and no stuck card blocks a new preview", async () => {
    await setSwitch(db, owner, DEMO_IDS.kakadeo, "test_generator", true);
    const [b] = await db.select({ name: s.batches.name }).from(s.batches).where(eq(s.batches.id, DEMO_IDS.batchKdBank));
    const a = cardOf(await runTurn(ctx(owner, stub(call("generate_test", { batch: b.name, count: 3 }))), `make a test for ${b.name}`))!;
    const old = new Date(Date.now() - 3 * 3_600_000).toISOString();
    await db.update(s.aiPendingActions).set({ status: "running", result: { claim: "x", claimedAt: old } }).where(eq(s.aiPendingActions.id, a.actionId));
    const b2 = cardOf(await runTurn(ctx(owner, stub(call("generate_test", { batch: b.name, count: 3 }))), `make another test for ${b.name}`));
    expect(b2).toBeDefined();
    expect((await rowOf(a.actionId)).status).toBe("unknown");
    // a fresh claim is left running
    await db.update(s.aiPendingActions).set({ status: "running", result: { claim: "y", claimedAt: new Date().toISOString() } }).where(eq(s.aiPendingActions.id, b2!.actionId));
    expect(cardOf(await runTurn(ctx(owner, stub(call("generate_test", { batch: b.name, count: 3 }))), `and a third test for ${b.name}`))).toBeDefined();
    expect((await rowOf(b2!.actionId)).status).toBe("running");
    await db.update(s.aiPendingActions).set({ status: "failed" }).where(eq(s.aiPendingActions.id, b2!.actionId));
  });
});

describe("2. an originless running card whose payment exists does not block new payment previews", () => {
  it("is closed as cancelled (not confirmed), with the receipt, and a new preview can be made", async () => {
    const old = await prepFee(94);
    const oldPayload = (await rowOf(old.actionId)).payload; // Round 6: the ledger row is verified against the card's payload, so an open card keeps it
    const first = await confirmCurrent(db, adminGeeta, old.actionId);
    expect(first.ok).toBe(true);
    await db.update(s.aiPendingActions).set({ status: "running", origin: null, result: {}, payload: oldPayload as never }).where(eq(s.aiPendingActions.id, old.actionId));
    const next = await prepFee(95);
    expect(next).toBeDefined();
    const r = await rowOf(old.actionId);
    expect(r.status).toBe("cancelled");
    expect(JSON.stringify(r.result)).toMatch(/Receipt/);
    await db.update(s.aiPendingActions).set({ status: "failed" }).where(eq(s.aiPendingActions.id, next.actionId));
  });
  it("a running card with an origin and no payment is not cancelled this way: it blocks a new payment preview until it ages out", async () => {
    const card = await prepFee(96);
    await db.update(s.aiPendingActions).set({ status: "running" }).where(eq(s.aiPendingActions.id, card.actionId));
    expect(await prepFee(97).catch(() => undefined)).toBeUndefined();
    expect((await rowOf(card.actionId)).status).toBe("running");
    await db.update(s.aiPendingActions).set({ status: "failed" }).where(eq(s.aiPendingActions.id, card.actionId));
  });
});

describe("3. #4 choice lineage follows explicit links", () => {
  it("a marked press must answer the very question that precedes it", async () => {
    const c1 = choices(["Class 9 Foundation"]);
    const other = choices(["somewhere else"]);
    const c2 = choices(["Aarav"]);
    await seed([
      { role: "user", content: "record 77 rupees cash please" },
      { role: "assistant", content: "Which batch?", cards: [c1] },
      { role: "user", content: "Class 9 Foundation", cards: PICKED(other.choiceId) },
      { role: "assistant", content: "Which student?", cards: [c2] },
    ]);
    expect((await resolveChoice(db, adminGeeta.userId, { id: c2.choiceId, index: 0 }))?.request).toBe("");
    await seed([
      { role: "user", content: "record 77 rupees cash please" },
      { role: "assistant", content: "Which batch?", cards: [c1] },
      { role: "user", content: "Class 9 Foundation", cards: PICKED(c1.choiceId) },
      { role: "assistant", content: "Which student?", cards: [c2] },
    ]);
    expect((await resolveChoice(db, adminGeeta.userId, { id: c2.choiceId, index: 0 }))?.request).toBe("record 77 rupees cash please");
  });
  it("a row from before the marker existed that exactly equals a button of the question before it is a press", async () => {
    const c1 = choices(["Class 9 Foundation", "Class 10 Maths"]);
    const c2 = choices(["Aarav"]);
    await seed([
      { role: "user", content: "record 77 rupees cash please" },
      { role: "assistant", content: "Which batch?", cards: [c1] },
      { role: "user", content: "Class 10 Maths" },
      { role: "assistant", content: "Which student?", cards: [c2] },
    ]);
    expect((await resolveChoice(db, adminGeeta.userId, { id: c2.choiceId, index: 0 }))?.request).toBe("record 77 rupees cash please");
    await seed([
      { role: "user", content: "record 77 rupees cash please" },
      { role: "assistant", content: "Which batch?", cards: [c1] },
      { role: "user", content: "Class 10 Maths please" }, // typed, not a label
      { role: "assistant", content: "Which student?", cards: [c2] },
    ]);
    expect((await resolveChoice(db, adminGeeta.userId, { id: c2.choiceId, index: 0 }))?.request).toBe("Class 10 Maths please");
  });
});

describe("4. #9 the final answer's quote check uses the typed request, not the clicked label", () => {
  it("an answer that names the student the person only clicked is marked as quoting stored text", async () => {
    const c = choices(["Aarav Demo Sharma"]);
    await seed([{ role: "user", content: "record 77 rupees cash please" }, { role: "assistant", content: "Which student?", cards: [c] }]);
    await runTurn(ctx(adminGeeta, stub(say("Okay, Aarav Demo Sharma it is."))), "", { id: c.choiceId, index: 0 });
    const a = (await lastRows()).find((r) => r.role === "assistant")!;
    expect(a.tainted).toBe(true);
  });
  it("a name the person typed is still not a quote", async () => {
    await seed([]);
    await runTurn(ctx(adminGeeta, stub(say("Okay, Aarav Demo Sharma it is."))), "tell me about Aarav Demo Sharma");
    const a = (await lastRows()).find((r) => r.role === "assistant")!;
    expect(a.tainted).toBe(false);
  });
});

describe("5. date grounding", () => {
  const D = { receivedOn: "2026-03-05" };
  it("today does not ground once another date (or yesterday) was typed", () => {
    expect(feeProblem(BASE)).toBeNull();
    expect(feeProblem(`${BASE} on 5 march`)).toBe("carried_taint");
    expect(feeProblem(`${BASE} yesterday`)).toBe("carried_taint");
    expect(feeProblem(`${BASE} dated 2026-03-05`)).toBe("carried_taint");
    expect(feeProblem(`${BASE} today 20 december`)).toBeNull();
  });
  it("an ISO date must be a whole token", () => {
    expect(feeProblem(`${BASE} on 2026-03-05`, D)).toBeNull();
    expect(feeProblem(`${BASE} ref 12026-03-05`, D)).toBe("carried_taint");
    expect(feeProblem(`${BASE} ref 2026-03-051`, D)).toBe("carried_taint");
    expect(feeProblem(`${BASE} ref 2026-03-05-9`, D)).toBe("carried_taint");
  });
  it("a decimal is not a date; day.month.year is", () => {
    expect(feeProblem(`${BASE} rate 5.3`, D)).toBe("carried_taint");
    expect(feeProblem(`${BASE} on 5.3.2026`, D)).toBeNull();
  });
  it("two-digit years in month-name expressions are honoured", () => {
    expect(feeProblem(`${BASE} on 5 Mar 26`, D)).toBeNull();
    expect(feeProblem(`${BASE} on 5 Mar 25`, D)).toBe("carried_taint");
    expect(feeProblem(`${BASE} on march 5 26`, D)).toBeNull();
    expect(feeProblem(`${BASE} on 5 Mar 2026`, D)).toBeNull();
  });
});

describe("6. batch and reference names ground as one in-order phrase", () => {
  const NAME = "Class 10 Maths Morning";
  it("reordered or scattered words do not name the batch; the phrase does, whatever its case and spacing", () => {
    expect(attProblem("mark Aarav present in Maths Class 10 Morning", NAME)).toBe("carried_taint");
    expect(attProblem("mark Aarav present, class 10 and later maths and morning", NAME)).toBe("carried_taint");
    expect(attProblem("mark Aarav present in CLASS   10  maths\tmorning", NAME)).toBeNull();
  });
  it("a repeated word must be typed as often as the name has it", () => {
    expect(attProblem("mark Aarav present in class 10 a", "Class 10 Class A")).toBe("carried_taint");
    expect(attProblem("mark Aarav present in class 10 class a", "Class 10 Class A")).toBeNull();
  });
  it("a payment reference is one in-order phrase too", () => {
    expect(feeProblem(`${BASE} ref 998877 UPI AB`, { reference: "UPI 998877 AB" })).toBe("carried_taint");
    // round 8: a reference with spaces has no unambiguous boundary, so it is asked about instead of accepted
    expect(feeProblem(`${BASE} ref upi 998877 ab`, { reference: "UPI 998877 AB" })).toBe("carried_taint");
    expect(feeProblem(`${BASE} ref upi-998877-ab`, { reference: "UPI-998877-AB" })).toBeNull();
  });
});

describe("7. successive clarifications keep the original request beyond the history window", () => {
  it("a chain longer than the ten rows the model sees still finds the typed request", async () => {
    const { rows, last } = chain(8);
    expect(rows.length).toBeGreaterThan(10);
    await seed(rows);
    expect((await resolveChoice(db, adminGeeta.userId, { id: last.choiceId, index: 0 }))?.request).toBe("record 77 rupees for Aarav");
    await clean();
    const r = await runTurn(ctx(adminGeeta, stub(call("record_fee", { student: "Aarav", amountRupees: 77, mode: "cash" }))), "", { id: last.choiceId, index: 0 });
    expect(cardOf(r)).toBeDefined();
  });
  it("the walk is bounded: 50 rows are followed, a longer chain yields no borrowed request", async () => {
    const edge = chain(24); // typed + 48 + final = 50 rows
    expect(edge.rows.length).toBe(50);
    await seed(edge.rows);
    expect((await resolveChoice(db, adminGeeta.userId, { id: edge.last.choiceId, index: 0 }))?.request).toBe("record 77 rupees for Aarav");
    const over = chain(25); // 52 rows: the typed request is beyond the bound
    await seed(over.rows);
    expect((await resolveChoice(db, adminGeeta.userId, { id: over.last.choiceId, index: 0 }))?.request).toBe("");
  });
  it("the model still sees only the last ten messages", async () => {
    const { rows } = chain(8);
    await seed(rows);
    let seen = 0;
    const spy: ChatLlm = { name: "spy", model: "spy", async chat(m: Parameters<ChatLlm["chat"]>[0]) { seen = (m as { length?: number }).length ?? (m as unknown as { messages: unknown[] }).messages?.length ?? 0; return say("Okay."); } };
    await runTurn(ctx(adminGeeta, spy), "hello");
    expect(seen).toBeLessThanOrEqual(1 + 2 + 10 + 1); // system, branch pair, history, this message
  });
});

describe("8. stronger source and ordering tests", () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(n) ? [p] : []; });
  const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  it("no code in src writes status running or confirmed to ai_pending_actions except advanceCard", () => {
    const hits: string[] = [];
    for (const f of walk("src")) {
      const t = strip(readFileSync(f, "utf8"));
      if (!/aiPendingActions|ai_pending_actions/.test(t)) continue;
      // drizzle: every .update(aiPendingActions).set(<args>) and .insert(aiPendingActions).values(<args>)
      for (const m of t.matchAll(/(?:update|insert)\(aiPendingActions\)\s*\.(?:set|values)\(([\s\S]*?)\)\s*\.(?:where|returning|onConflict)/g)) {
        const args = m[1];
        if (/["'`](running|confirmed)["'`]/.test(args)) hits.push(`${f}: literal status in ${args.slice(0, 60)}`);
        if (/\bstatus\b/.test(args) && !/status:\s*["'`](pending|cancelled|failed|unknown)["'`]/.test(args)) hits.push(`${f}: non-literal status in ${args.slice(0, 60)}`);
        if (/^\s*[A-Za-z_$][\w$]*\s*$/.test(args)) { if (!(f.replaceAll("\\", "/").endsWith("agent/pending.ts") && args.trim() === "to")) hits.push(`${f}: statuses passed as a variable (${args.trim()})`); }
        if (/\.\.\./.test(args)) hits.push(`${f}: spread into the status update`);
      }
      // raw SQL
      for (const m of t.matchAll(/(?:update\s+ai_pending_actions\s+set|insert\s+into\s+ai_pending_actions)([\s\S]*?)(?:where|returning|`\))/gi)) if (/status\s*=\s*(?!case)[^,]*\b(running|confirmed)\b|\b(running|confirmed)\b[^,]*then/i.test(m[1])) hits.push(`${f}: raw SQL sets running/confirmed`);
    }
    expect(hits).toEqual([]);
    // advanceCard itself is the one place, and it requires an origin
    const p = readFileSync("src/server/ai/agent/pending.ts", "utf8");
    expect(p).toMatch(/export async function advanceCard[\s\S]*?isNotNull\(aiPendingActions\.origin\)/);
  });
  it("the outside-run fence takes the shared switch lock before it locks the user row", async () => {
    await setSwitch(db, owner, DEMO_IDS.kakadeo, "test_generator", true);
    const [b] = await db.select({ name: s.batches.name }).from(s.batches).where(eq(s.batches.id, DEMO_IDS.batchKdBank));
    const card = cardOf(await runTurn(ctx(owner, stub(call("generate_test", { batch: b.name, count: 3 }))), `make a test for ${b.name}`))!;
    const a = logged();
    const out = await confirmCurrent(a.l, owner, card.actionId, { llm: scriptedLlm() });
    expect(out.ok).toBe(true);
    const userShare = a.seen.map((q, i) => (/from "users"/.test(q) && /for share/.test(q) ? i : -1)).filter((i) => i >= 0);
    expect(userShare.length).toBeGreaterThanOrEqual(2); // the claim transaction and at least one fence
    // every fence call (all but the first, which is the claim transaction's own read) is entered through the shared advisory lock
    for (const i of userShare.slice(1)) expect(a.seen[i - 1]).toMatch(/pg_advisory_xact_lock_shared/);
    // and in the claim transaction the lock came before any row lock
    const lock = a.seen.findIndex((q) => /pg_advisory_xact_lock_shared/.test(q));
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(lock).toBeLessThan(a.seen.findIndex((q) => /for (update|share)/.test(q)));
  });
});
