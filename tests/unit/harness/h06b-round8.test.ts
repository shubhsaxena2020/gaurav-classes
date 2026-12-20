/**
 * WP-06b round 8 (docs/harness/WP-06B-CODEX-RECHECK.md, "Round 8 fixes"). PGlite is one connection, so lock behaviour is asserted from the SQL issued, not from real concurrency.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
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
import { confirmPending } from "@/server/ai/agent/pending";
import { TurnGuard } from "@/server/ai/agent/guard";
import { runRetention } from "@/server/retention";
import { recordPayment } from "@/server/fees";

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
const prepFee = async (rupees: number) => {
  await db.update(s.students).set({ school: "" }).where(eq(s.students.id, DEMO_IDS.stuAarav));
  return cardOf(await runTurn(ctx(adminGeeta, stub(call("record_fee", { student: "Aarav", amountRupees: rupees, mode: "cash" }))), `record ${rupees} rupees cash for Aarav`))!;
};
const logged = () => {
  const seen: string[] = [];
  const l = drizzle((db as unknown as { $client: never }).$client, { schema, logger: { logQuery: (q: string) => void seen.push(q.toLowerCase()) } }) as unknown as DB;
  return { seen, l };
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

describe("A. receipt metadata is gated by the live fee permission AND the receipt's branch on every path", () => {
  const setup = async (rupees: number, status: "confirmed" | "cancelled", withBranchInResult: boolean) => {
    const card = await prepFee(rupees);
    const p = (await rowOf(card.actionId)).payload as { enrolmentId: string; receivedOn: string };
    const pay = await recordPayment(db, adminGeeta, { enrolmentId: p.enrolmentId, amountPaise: rupees * 100, mode: "cash", receivedOn: p.receivedOn, idempotencyKey: `ai-${card.actionId}` }, "");
    const result = { message: `Recorded Rs ${rupees} from Aarav. Receipt ${pay.receiptNo}.`, link: { href: `/receipts/${pay.id}`, label: "Open receipt" }, ...(withBranchInResult ? { branchId: pay.branchId } : {}) };
    await db.update(s.aiPendingActions).set({ status, result: result as never }).where(eq(s.aiPendingActions.id, card.actionId));
    const msg = await db.insert(s.aiChatMessages).values({ userId: adminGeeta.userId, role: "assistant", content: "x", tainted: false, cards: [{ type: "preview", actionId: card.actionId, tool: "record_fee", preview: { title: "t", lines: [] }, expiresAt: new Date().toISOString(), rev: "r" }] as never }).returning({ id: s.aiChatMessages.id });
    return { card, pay, msgId: msg[0].id };
  };
  const moveToOtherBranch = async () => {
    const before = await db.select().from(s.userBranches).where(eq(s.userBranches.userId, adminGeeta.userId));
    await db.delete(s.userBranches).where(eq(s.userBranches.userId, adminGeeta.userId));
    await db.insert(s.userBranches).values({ userId: adminGeeta.userId, branchId: DEMO_IDS.kalyanpur });
    return async () => {
      await db.delete(s.userBranches).where(eq(s.userBranches.userId, adminGeeta.userId));
      if (before.length) await db.insert(s.userBranches).values(before);
    };
  };
  const leaks = (v: unknown) => expect(JSON.stringify(v)).not.toMatch(/Receipt \d|\/receipts\/|Aarav|\b\d{2,}\b/);

  it("a CONFIRMED replay shows no student, amount, number or link once the person lost the receipt's branch", async () => {
    const { card, msgId } = await setup(81, "confirmed", false);
    const ok = await confirmPending(db, adminGeeta, card.actionId, { rev: "" });
    expect(ok.ok && ok.result.link?.href).toMatch(/^\/receipts\//); // branch still held: shown
    const restore = await moveToOtherBranch();
    try {
      const after = await confirmPending(db, await scopeFor(adminGeeta.userId), card.actionId, { rev: "" });
      expect(after.ok).toBe(true);
      leaks(after);
      expect(after.ok && after.result.link).toBeUndefined();
    } finally {
      await restore();
      await db.delete(s.aiChatMessages).where(eq(s.aiChatMessages.id, msgId));
    }
  });
  it("a CANCELLED card whose result carries the branch, and the chat history, are gated the same way", async () => {
    const { card, msgId } = await setup(82, "cancelled", true);
    const restore = await moveToOtherBranch();
    try {
      const after = await confirmPending(db, await scopeFor(adminGeeta.userId), card.actionId, { rev: "" });
      expect(after.ok).toBe(false);
      leaks(after);
      const hist = await chatHistory(db, adminGeeta.userId);
      const shown = hist.flatMap((m) => m.cards).find((c) => c.type === "preview" && c.actionId === card.actionId) as { closed?: unknown } | undefined;
      expect(shown?.closed).toBeUndefined();
    } finally {
      await restore();
      await db.delete(s.aiChatMessages).where(eq(s.aiChatMessages.id, msgId));
    }
  });
  it("the transaction-error RECOVERY path goes through the same check (no receipt for a lost branch)", async () => {
    const card = await prepFee(83);
    const row = await rowOf(card.actionId);
    const p = row.payload as { enrolmentId: string; receivedOn: string };
    const pay = await recordPayment(db, adminGeeta, { enrolmentId: p.enrolmentId, amountPaise: 8300, mode: "cash", receivedOn: p.receivedOn, idempotencyKey: `ai-${card.actionId}` }, "");
    // The commit happened but its acknowledgement was lost: the transaction call throws after the row became confirmed, and the recovery re-reads the row.
    let restore: (() => Promise<void>) | undefined;
    const lost = Object.create(db, {
      transaction: {
        value: async () => {
          await db.update(s.aiPendingActions).set({ status: "confirmed", result: { message: `Recorded Rs 83 from Aarav. Receipt ${pay.receiptNo}.`, link: { href: `/receipts/${pay.id}`, label: "Open receipt" } } as never }).where(eq(s.aiPendingActions.id, card.actionId));
          restore = await moveToOtherBranch(); // access moves on before the recovery read
          throw new Error("connection lost");
        },
      },
    }) as DB;
    const mine = await scopeFor(adminGeeta.userId);
    try {
      const out = await confirmPending(lost, mine, card.actionId, { rev: card.rev });
      expect(out.ok).toBe(true);
      leaks(out);
      expect(out.ok && out.result.link).toBeUndefined();
    } finally {
      await restore?.();
    }
  });
});

describe("B. dates and references stay distinct in the grounding check", () => {
  const NOW = new Date("2026-12-20T06:00:00Z");
  const BASE = "record 77 rupees cash for Aarav";
  const fee = (corpus: string, extra: Record<string, unknown> = {}) =>
    new TurnGuard("branch_admin", "x", new Boundary({ names: [] }), { tainted: true, corpus }).carryProblem("record_fee", { studentName: "Aarav", amountPaise: 7700, mode: "cash", receivedOn: "2026-12-20", reference: "", ...extra }, NOW);
  const att = (corpus: string, date: string) =>
    new TurnGuard("branch_admin", "x", new Boundary({ names: [] }), { tainted: true, corpus }).carryProblem("mark_attendance", { batchName: "Class 10 A", changes: [{ name: "Aarav" }], date }, NOW);

  it("an explicitly labelled date is preserved (payment)", () => {
    expect(fee(`${BASE} date:2026-03-05`, { receivedOn: "2026-03-05" })).toBeNull();
    expect(fee(`${BASE} date: 5 Mar 2026`, { receivedOn: "2026-03-05" })).toBeNull();
    expect(fee(`${BASE} dated:5/3/2026`, { receivedOn: "2026-03-05" })).toBeNull();
    expect(fee(`${BASE} for:2026-03-05`, { receivedOn: "2026-03-05" })).toBeNull();
    expect(fee(`${BASE} on:2026-03-05`, { receivedOn: "2026-03-05" })).toBeNull();
  });
  it("an explicitly labelled date is preserved, and a different card date is refused (attendance)", () => {
    expect(att("mark attendance Class 10 A Aarav date:2026-03-05", "2026-03-05")).toBeNull();
    expect(att("mark attendance Class 10 A Aarav date: 5 Mar 2026", "2026-03-05")).toBeNull();
    expect(att("mark attendance Class 10 A Aarav date:2026-03-05", "2026-12-20")).toBe("carried_taint");
    expect(att("mark attendance Class 10 A Aarav date:2026-03-05", "2026-03-06")).toBe("carried_taint");
  });
  it("a reference that looks like a date never grounds the payment date", () => {
    expect(fee(`${BASE} ref 2026-03-05`, { receivedOn: "2026-03-05", reference: "2026-03-05" })).toBe("carried_taint");
    expect(fee(`${BASE} utr: 05/03/2026`, { receivedOn: "2026-03-05", reference: "05/03/2026" })).toBe("carried_taint");
    // a bare reference token (no label) equal to the reference argument does not ground it either
    expect(fee(`${BASE} 2026-03-05`, { receivedOn: "2026-03-05", reference: "2026-03-05" })).toBe("carried_taint");
    // ... but the same text written as a date after a date label is the date, and the reference may be that string too
    expect(fee(`${BASE} on 2026-03-05 ref 2026-03-05`, { receivedOn: "2026-03-05", reference: "2026-03-05" })).toBeNull();
  });
  it("the complete reference is required: fragments split by colon, comma, semicolon or space do not ground", () => {
    expect(fee(`${BASE} ref AB-12,34`, { reference: "AB-12" })).toBe("carried_taint");
    expect(fee(`${BASE} ref AB-12;34`, { reference: "AB-12" })).toBe("carried_taint");
    expect(fee(`${BASE} ref AB-12:34`, { reference: "AB-12" })).toBe("carried_taint");
    expect(fee(`${BASE} ref AB-12 34`, { reference: "AB-12 34" })).toBe("carried_taint"); // a space inside a reference: boundary ambiguous, so ask
    expect(fee(`${BASE} ref AB-12 34`, { reference: "AB-12" })).toBe("carried_taint"); // round 9: the truncated first token is not a complete reference either
    expect(fee(`${BASE} ref A,B`, { reference: "A,B" })).toBe("carried_taint"); // a comma inside: ambiguous, so ask
    expect(fee(`${BASE} ref AB-12-34`, { reference: "AB-12-34" })).toBeNull();
    expect(fee(`${BASE} (ref:UTR9),`, { reference: "UTR9" })).toBeNull();
    expect(fee(`${BASE} ref AB-12-34.`, { reference: "AB-12-34" })).toBeNull();
  });
  it("ambiguous dates do not default to today: two different dates, or a date only inside a reference, fail", () => {
    expect(fee(`${BASE} on 5 March and 6 March`, { receivedOn: "2026-03-05" })).toBe("carried_taint");
    expect(fee(`${BASE} on 5 March and 6 March`, { receivedOn: "2026-12-20" })).toBe("carried_taint");
    expect(fee(`${BASE} ref REF/2026-03-05/12`, { receivedOn: "2026-12-20", reference: "REF/2026-03-05/12" })).toBe("carried_taint");
    expect(fee(`${BASE} ref INV-05.03.26`, { receivedOn: "2026-12-20" })).toBe("carried_taint");
    expect(att("mark attendance Class 10 A Aarav on 5 March and 6 March", "2026-12-20")).toBe("carried_taint");
    expect(att("mark attendance Class 10 A Aarav on 5 March and 6 March", "2026-03-05")).toBe("carried_taint");
    // and no date at all still defaults to today
    expect(fee(BASE)).toBeNull();
    expect(att("mark attendance Class 10 A Aarav", "2026-12-20")).toBeNull();
  });
});

describe("1. the duplicate lookup is locked at the student level, in one deterministic order", () => {
  it("locks every enrolment row of the student (ORDER BY id, FOR UPDATE) before reading them", async () => {
    const card = await prepFee(84);
    const a = logged();
    await confirmPending(a.l, adminGeeta, card.actionId, { rev: "" }); // stale rev: stops after the locked check, which is where the binding runs
    const lock = a.seen.filter((q) => /from "enrolments"/.test(q) && /"student_id" = \$1/.test(q) && /for update/.test(q));
    expect(lock.length).toBeGreaterThan(0);
    expect(lock[0]).toMatch(/order by "enrolments"\."id"/);
    const firstOwn = a.seen.findIndex((q) => /from "enrolments"/.test(q) && /"student_id" = \$1/.test(q) && /for update/.test(q));
    const dupLookup = a.seen.findIndex((q) => /from "payments"/.test(q) && /24 hours/.test(q));
    if (dupLookup >= 0) expect(firstOwn).toBeLessThan(dupLookup);
  });
});

describe("9. retention scans are ordered, and the delete candidate never waits on a locked row", () => {
  it("orders the ordinary scrub query and takes the 30-day delete candidates FOR UPDATE SKIP LOCKED", async () => {
    await db.delete(s.aiPendingActions);
    const old = new Date(Date.now() - 40 * 86_400_000);
    await db.insert(s.aiPendingActions).values({ id: randomUUID(), userId: adminGeeta.userId, tool: "record_fee", payload: {}, payloadHash: "x", preview: {}, status: "cancelled", expiresAt: old, createdAt: old });
    const a = logged();
    await runRetention(a.l, { chunk: 5 });
    const scrub = a.seen.find((q) => /select id, user_id from ai_pending_actions/.test(q))!;
    expect(scrub).toMatch(/order by created_at/);
    const del = a.seen.find((q) => /delete from ai_pending_actions/.test(q))!;
    expect(del).toMatch(/order by created_at limit \$\d+ for update skip locked/);
    await db.delete(s.aiPendingActions);
  });
});
