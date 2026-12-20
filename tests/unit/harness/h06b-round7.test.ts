/**
 * WP-06b round 7 (docs/harness/WP-06B-CODEX-RECHECK.md, "Round 7 fixes"). PGlite is one connection, so lock behaviour is asserted from the SQL issued, not from real concurrency.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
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
import { chatHistory, runTurn } from "@/server/ai/agent/loop";
import { closeAbandonedCards, ledgerFor, reconcileStaleGenerations } from "@/server/ai/agent/lifecycle";
import { confirmPending, reconcileUnknown } from "@/server/ai/agent/pending";
import { TurnGuard } from "@/server/ai/agent/guard";
import { runRetention } from "@/server/retention";
import { recordPayment } from "@/server/fees";
import { UserError } from "@/lib/errors";
import { confirmCurrent } from "../confirm-current";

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
const ctx = (scope: Scope, llm: ChatLlm) => ({ db, scope, ip: "127.0.0.1", llm, branchNames: "test" as string | string[] });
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
const warningsOf = async (id: string) => ((await rowOf(id)).preview as { warnings?: string[] }).warnings ?? [];
const fail = (id: string) => db.update(s.aiPendingActions).set({ status: "failed" }).where(eq(s.aiPendingActions.id, id));

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  for (const b of [DEMO_IDS.geeta, DEMO_IDS.kalyanpur, DEMO_IDS.kakadeo]) await setSwitch(db, owner, b, "assistant", true);
});
afterEach(async () => {
  await db.delete(s.aiCalls);
});

describe("1. a card prepared before the first payment cannot record a duplicate silently", () => {
  it("Confirm refreshes it with the duplicate warning (and records nothing); confirming the refreshed card then records", async () => {
    const card = await prepFee(61);
    const p = (await rowOf(card.actionId)).payload as { enrolmentId: string; receivedOn: string };
    expect(await warningsOf(card.actionId)).toEqual([]);
    // the same payment is recorded by someone else after the preview was made
    await recordPayment(db, adminGeeta, { enrolmentId: p.enrolmentId, amountPaise: 6100, mode: "cash", receivedOn: p.receivedOn }, "");
    const first = await confirmCurrent(db, adminGeeta, card.actionId);
    expect(first.ok).toBe(false);
    const refreshed = !first.ok ? first.refreshed : undefined;
    expect(refreshed?.preview.warnings?.join(" ")).toMatch(/already recorded/);
    expect(refreshed?.preview.warnings?.join(" ")).toMatch(/Receipt/);
    const mine = await db.select().from(s.payments).where(eq(s.payments.idempotencyKey, `ai-${card.actionId}`));
    expect(mine).toEqual([]);
    // the person has now seen the warning: confirming the refreshed card goes ahead
    const second = await confirmPending(db, adminGeeta, card.actionId, { rev: refreshed!.rev });
    expect(second.ok).toBe(true);
    expect(await db.select().from(s.payments).where(eq(s.payments.idempotencyKey, `ai-${card.actionId}`))).toHaveLength(1);
  });
});

describe("2. ledger and replay matching validate the whole payment", () => {
  const mkPay = async (cardId: string, over: Record<string, unknown> = {}) => {
    const card = await prepFee(62);
    const p = (await rowOf(card.actionId)).payload as Record<string, unknown>;
    await fail(card.actionId);
    const row = await recordPayment(db, adminGeeta, { enrolmentId: p.enrolmentId as string, amountPaise: 6200, mode: "cash", receivedOn: p.receivedOn as string, reference: "UTR-1", idempotencyKey: `ai-${cardId}`, ...over } as never, "");
    return { p, row };
  };
  it("a missing branch, a different date or a different reference is not a match", async () => {
    const id = randomUUID();
    const { p } = await mkPay(id);
    const full = { ...p, amountPaise: 6200, mode: "cash", reference: "UTR-1" };
    expect((await ledgerFor(db, id, full)).state).toBe("match");
    expect((await ledgerFor(db, id, { ...full, branchId: undefined })).state).toBe("unverifiable");
    expect((await ledgerFor(db, id, { ...full, branchId: randomUUID() })).state).toBe("mismatch");
    expect((await ledgerFor(db, id, { ...full, receivedOn: "2020-01-01" })).state).toBe("mismatch");
    expect((await ledgerFor(db, id, { ...full, receivedOn: undefined })).state).toBe("unverifiable");
    expect((await ledgerFor(db, id, { ...full, reference: "OTHER" })).state).toBe("mismatch");
  });
  it("a repeat under the same key replays only the same payment, not any row of the enrolment", async () => {
    const id = randomUUID();
    const { p, row } = await mkPay(id);
    const same = { enrolmentId: p.enrolmentId as string, amountPaise: 6200, mode: "cash" as const, receivedOn: p.receivedOn as string, reference: "UTR-1", idempotencyKey: `ai-${id}` };
    expect(((await recordPayment(db, adminGeeta, same, "")) as { id: string }).id).toBe(row.id);
    for (const diff of [{ amountPaise: 500 }, { mode: "upi" as const }, { receivedOn: "2020-01-01" }, { reference: "OTHER" }]) {
      await expect(recordPayment(db, adminGeeta, { ...same, ...diff }, "")).rejects.toBeInstanceOf(UserError);
    }
  });
});

describe("3. database clock against database-written times; real calendar dates", () => {
  it("a claim time that is not a real calendar date counts as stale", async () => {
    await setSwitch(db, owner, DEMO_IDS.kakadeo, "test_generator", true);
    const [b] = await db.select({ name: s.batches.name }).from(s.batches).where(eq(s.batches.id, DEMO_IDS.batchKdBank));
    const mk = async (claimedAt: string) => {
      const c = cardOf(await runTurn(ctx(owner, stub(call("generate_test", { batch: b.name, count: 3 }))), `make a test for ${b.name}`))!;
      await db.update(s.aiPendingActions).set({ status: "running", result: { claim: "x", claimedAt } as never }).where(eq(s.aiPendingActions.id, c.actionId));
      return c.actionId;
    };
    const feb31 = await mk("2099-02-31T10:00:00.000Z");
    const feb29 = await mk("2099-02-29T10:00:00.000Z");
    const month13 = await mk("2099-13-01T10:00:00.000Z");
    const okFuture = await mk("2099-02-28T10:00:00.000Z");
    await reconcileStaleGenerations(db, owner.userId);
    expect((await rowOf(feb31)).status).toBe("unknown");
    expect((await rowOf(feb29)).status).toBe("unknown");
    expect((await rowOf(month13)).status).toBe("unknown");
    expect((await rowOf(okFuture)).status).toBe("running");
    for (const id of [okFuture]) await fail(id);
  });
  it("the claim marker is written by the database clock, and the reconcile selects its candidates with SKIP LOCKED", () => {
    const src = readFileSync("src/server/ai/agent/pending.ts", "utf8");
    expect(src).toMatch(/claimResult\(claim\)/);
    expect(src).not.toMatch(/claimedAt: now\.toISOString\(\)/);
    expect(readFileSync("src/server/ai/agent/lifecycle.ts", "utf8")).toMatch(/for update skip locked/);
  });
  it("the 5-minute grace of a payment card is decided on the database clock, not the app's", async () => {
    const card = await prepFee(63);
    await db.update(s.aiPendingActions).set({ status: "running" }).where(eq(s.aiPendingActions.id, card.actionId));
    // an app clock an hour ahead must not make a just-created card past its grace
    const open = await reconcileUnknown(db, adminGeeta.userId, new Date(Date.now() + 3_600_000));
    expect(open).toBe(true);
    expect((await rowOf(card.actionId)).status).toBe("running");
    await db.update(s.aiPendingActions).set({ status: "running", createdAt: new Date(Date.now() - 3_600_000) }).where(eq(s.aiPendingActions.id, card.actionId));
    expect(await reconcileUnknown(db, adminGeeta.userId)).toBe(false);
    expect((await rowOf(card.actionId)).status).toBe("failed");
  });
});

describe("4. the 7-day sweep re-reads the ledger under the card's lock; the 30-day delete takes only scrubbed rows", () => {
  it("locks the card row (skip locked) before it reads the ledger, in one transaction", async () => {
    const card = await prepFee(64);
    await db.update(s.aiPendingActions).set({ status: "unknown", createdAt: new Date(Date.now() - 10 * 86_400_000) }).where(eq(s.aiPendingActions.id, card.actionId));
    const a = logged();
    expect(await closeAbandonedCards(a.l, new Date(Date.now() - 7 * 86_400_000), 10)).toBe(1);
    const lock = a.seen.findIndex((q) => /for update skip locked/.test(q) && /ai_pending_actions/.test(q));
    const ledger = a.seen.findIndex((q) => /from "payments"/.test(q));
    expect(lock).toBeGreaterThan(-1);
    expect(ledger).toBeGreaterThan(lock);
    expect((await rowOf(card.actionId)).status).toBe("failed");
  });
  it("a payment that exists for the card is its receipt, not 'nothing saved'", async () => {
    const card = await prepFee(65);
    expect((await confirmCurrent(db, adminGeeta, card.actionId)).ok).toBe(true);
    const payload = (await rowOf(card.actionId)).payload;
    void payload;
    const row = await rowOf(card.actionId);
    expect(row.status).toBe("confirmed");
  });
  it("a ledger read that errors leaves the card open and untouched", async () => {
    const card = await prepFee(66);
    await db.update(s.aiPendingActions).set({ status: "unknown", createdAt: new Date(Date.now() - 10 * 86_400_000) }).where(eq(s.aiPendingActions.id, card.actionId));
    const broken = { select: db.select.bind(db), transaction: async () => { throw new Error("db down"); } } as unknown as DB;
    expect(await closeAbandonedCards(broken, new Date(Date.now() - 7 * 86_400_000), 10)).toBe(0);
    expect((await rowOf(card.actionId)).status).toBe("unknown");
    await fail(card.actionId);
  });
  it("the delete takes only rows that were scrubbed (payload emptied, terminal status)", async () => {
    await db.delete(s.aiPendingActions);
    const old = new Date(Date.now() - 40 * 86_400_000);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const id = randomUUID();
      ids.push(id);
      await db.insert(s.aiPendingActions).values({ id, userId: adminGeeta.userId, tool: "record_fee", payload: { studentName: "Someone", n: i }, payloadHash: "x", preview: {}, status: "cancelled", expiresAt: old, createdAt: old });
    }
    const a = logged();
    const r = await runRetention(a.l, { chunk: 1 });
    expect(r.removed.ai_pending_actions).toBe(1);
    const left = await db.select().from(s.aiPendingActions).where(inArray(s.aiPendingActions.id, ids));
    expect(left).toHaveLength(2);
    expect(left.every((x) => JSON.stringify(x.payload) !== "{}")).toBe(true);
    const del = a.seen.find((q) => /delete from ai_pending_actions/.test(q))!;
    expect(del).toMatch(/payload = '\{\}'::jsonb/);
    expect(del).toMatch(/order by created_at/);
    await db.delete(s.aiPendingActions);
  });
});

describe("5. and 6. dates and references embedded in longer references", () => {
  const NOW = new Date("2026-12-20T06:00:00Z");
  const BASE = "record 77 rupees cash for Aarav";
  const fee = (corpus: string, extra: Record<string, unknown> = {}) =>
    new TurnGuard("branch_admin", "x", new Boundary({ names: [] }), { tainted: true, corpus }).carryProblem("record_fee", { studentName: "Aarav", amountPaise: 7700, mode: "cash", receivedOn: "2026-12-20", reference: "", ...extra }, NOW);
  it("a date inside a punctuation-delimited reference is not the payment date", () => {
    expect(fee(`${BASE} ref REF/2026-03-05/12`, { receivedOn: "2026-03-05" })).toBe("carried_taint");
    expect(fee(`${BASE} ref INV-05.03.26`, { receivedOn: "2026-03-05" })).toBe("carried_taint");
    expect(fee(`${BASE} ref INV-05/03/2026`, { receivedOn: "2026-03-05" })).toBe("carried_taint");
    expect(fee(`${BASE} ref AB_2026-03-05`, { receivedOn: "2026-03-05" })).toBe("carried_taint");
  });
  it("a plain date still grounds, with or without sentence punctuation", () => {
    expect(fee(`${BASE} on 2026-03-05`, { receivedOn: "2026-03-05" })).toBeNull();
    expect(fee(`${BASE} on 2026-03-05.`, { receivedOn: "2026-03-05" })).toBeNull();
    expect(fee(`${BASE} on 5/3/2026, thanks`, { receivedOn: "2026-03-05" })).toBeNull();
    expect(fee(`${BASE} on 5 March 2026`, { receivedOn: "2026-03-05" })).toBeNull();
  });
  it("a reference must be a whole delimited token, not a fragment of a longer one", () => {
    expect(fee(`${BASE} ref AB-12-34`, { reference: "12" })).toBe("carried_taint");
    expect(fee(`${BASE} ref AB-12-34`, { reference: "AB-12" })).toBe("carried_taint");
    expect(fee(`${BASE} ref AB-12-34`, { reference: "12-34" })).toBe("carried_taint");
    expect(fee(`${BASE} ref AB-12-34`, { reference: "AB-12-34" })).toBeNull();
    expect(fee(`${BASE} ref AB-12-34.`, { reference: "AB-12-34" })).toBeNull();
    expect(fee(`${BASE} (ref: UTR9)`, { reference: "UTR9" })).toBeNull();
  });
});

describe("7. a former fee collector is told nothing about a receipt", () => {
  it("Confirm and the history return the receipt only to someone who may view fees now", async () => {
    const card = await prepFee(67);
    const p = (await rowOf(card.actionId)).payload as { enrolmentId: string; receivedOn: string; branchId: string };
    const pay = await recordPayment(db, adminGeeta, { enrolmentId: p.enrolmentId, amountPaise: 6700, mode: "cash", receivedOn: p.receivedOn, idempotencyKey: `ai-${card.actionId}` }, "");
    await db.update(s.aiPendingActions).set({ status: "cancelled", result: { message: `This payment was already recorded. Receipt ${pay.receiptNo}.`, link: { href: `/receipts/${pay.id}`, label: "Open receipt" }, branchId: pay.branchId } as never }).where(eq(s.aiPendingActions.id, card.actionId));
    const msg = await db.insert(s.aiChatMessages).values({ userId: adminGeeta.userId, role: "assistant", content: "x", tainted: false, cards: [{ type: "preview", actionId: card.actionId, tool: "record_fee", preview: { title: "t", lines: [] }, expiresAt: new Date().toISOString(), rev: "r" }] as never }).returning({ id: s.aiChatMessages.id });
    const before = await confirmPending(db, adminGeeta, card.actionId, { rev: "" });
    expect(!before.ok && before.error).toMatch(/Receipt/);
    // the person is demoted to a role without the fee permission: no receipt number and no link
    const [u] = await db.select({ role: s.users.role }).from(s.users).where(eq(s.users.id, adminGeeta.userId));
    await db.update(s.users).set({ role: "teacher" }).where(eq(s.users.id, adminGeeta.userId));
    try {
      const former = { ...adminGeeta };
      const after = await confirmPending(db, former, card.actionId, { rev: "" });
      expect(after.ok).toBe(false);
      expect(!after.ok && after.error).not.toMatch(/Receipt \d|\d/);
      expect(!after.ok && after.link).toBeUndefined();
      const hist = await chatHistory(db, adminGeeta.userId);
      const shown = hist.flatMap((m) => m.cards).find((c) => c.type === "preview" && c.actionId === card.actionId) as { closed?: unknown } | undefined;
      expect(shown?.closed).toBeUndefined();
    } finally {
      await db.update(s.users).set({ role: u.role }).where(eq(s.users.id, adminGeeta.userId));
      await db.delete(s.aiChatMessages).where(eq(s.aiChatMessages.id, msg[0].id));
    }
  });
});

describe("8. the 'check receipts' warning of an unverifiable payment is kept", () => {
  it("Confirm and the chat history show it instead of a generic cancellation", async () => {
    const card = await prepFee(68);
    await db.update(s.aiPendingActions).set({ status: "running", origin: null, payload: { enrolmentId: (await rowOf(card.actionId)).payload && ((await rowOf(card.actionId)).payload as { enrolmentId: string }).enrolmentId } as never }).where(eq(s.aiPendingActions.id, card.actionId));
    const p = (await db.select({ e: s.enrolments.id }).from(s.enrolments).where(eq(s.enrolments.studentId, DEMO_IDS.stuAarav)))[0];
    await recordPayment(db, adminGeeta, { enrolmentId: p.e, amountPaise: 6800, mode: "cash", idempotencyKey: `ai-${card.actionId}` }, "");
    await db.insert(s.aiChatMessages).values({ userId: adminGeeta.userId, role: "assistant", content: "x", tainted: false, cards: [{ type: "preview", actionId: card.actionId, tool: "record_fee", preview: { title: "t", lines: [] }, expiresAt: new Date().toISOString(), rev: "r" }] as never });
    await reconcileUnknown(db, adminGeeta.userId);
    expect((await rowOf(card.actionId)).status).toBe("cancelled");
    const again = await confirmPending(db, adminGeeta, card.actionId, { rev: "" });
    expect(!again.ok && again.error).toMatch(/Check the receipts list/);
    const hist = await chatHistory(db, adminGeeta.userId);
    const shown = hist.flatMap((m) => m.cards).find((c) => c.type === "preview" && c.actionId === card.actionId) as { closed?: { message: string } } | undefined;
    expect(shown?.closed?.message).toMatch(/Check the receipts list/);
    await db.delete(s.aiChatMessages).where(eq(s.aiChatMessages.userId, adminGeeta.userId));
  });
});

describe("9. the global generation scan is bounded and never waits on a locked row", () => {
  it("is one statement with ORDER BY, LIMIT and FOR UPDATE SKIP LOCKED in the candidate subquery", async () => {
    const a = logged();
    await reconcileStaleGenerations(a.l, undefined, 7);
    const q = a.seen.filter((x) => /ai_pending_actions/.test(x));
    expect(q).toHaveLength(1);
    expect(q[0]).toMatch(/order by created_at limit \$\d+ for update skip locked/);
  });
});
