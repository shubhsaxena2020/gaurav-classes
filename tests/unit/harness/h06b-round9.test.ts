/**
 * WP-06b round 9 (docs/harness/WP-06B-CODEX-RECHECK.md, "Round 9 fixes"). PGlite is one connection, so lock behaviour is asserted from the SQL issued; the real two-connection
 * proof is tests/unit/h06b-locks-pg.test.ts (skipped unless TEST_PG_URL is set).
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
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
import { recordPayment } from "@/server/fees";
import { KINDS } from "@/server/import-kinds";
import { todayIST } from "@/lib/money";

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
const cardOf = (r: Awaited<ReturnType<typeof runTurn>>) => r.cards.find((c) => c.type === "preview") as (Card & { preview: { warnings?: string[] } }) | undefined;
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

describe("1. grounding fails closed when a date or a reference is ambiguous", () => {
  const NOW = new Date("2026-12-20T06:00:00Z");
  const BASE = "record 77 rupees cash for Aarav";
  const fee = (corpus: string, extra: Record<string, unknown> = {}) => feeG(corpus, extra).p;
  const feeG = (corpus: string, extra: Record<string, unknown> = {}) => {
    const g = new TurnGuard("branch_admin", "x", new Boundary({ names: [] }), { tainted: true, corpus });
    const p = g.carryProblem("record_fee", { studentName: "Aarav", amountPaise: 7700, mode: "cash", receivedOn: "2026-12-20", reference: "", ...extra }, NOW);
    return { p, why: g.carryReason };
  };
  const att = (corpus: string, date: string) => {
    const g = new TurnGuard("branch_admin", "x", new Boundary({ names: [] }), { tainted: true, corpus });
    return g.carryProblem("mark_attendance", { batchName: "Class 10 A", changes: [{ name: "Aarav" }], date }, NOW);
  };
  const ATT = "mark attendance Class 10 A Aarav";

  it("a. a month-first date after a reference label never grounds the payment date", () => {
    for (const t of ["ref March 5", "cheque Mar 5 2026", "ref march 5th", "utr Mar 5, 2026"]) {
      expect(fee(`${BASE} ${t}`, { receivedOn: "2026-03-05" }), t).toBe("carried_taint");
      expect(fee(`${BASE} ${t}`, { receivedOn: "2026-12-20" }), t).toBe("carried_taint"); // and today is not assumed instead
    }
    // the whole span is masked, so a labelled date next to it is the only date and still grounds
    expect(fee(`${BASE} ref AB-12, on 6 March`, { receivedOn: "2026-03-06", reference: "AB-12" })).toBeNull();
  });
  it("b. 'cheque 5 Mar' (a date-like fragment inside a reference span) does not default to today", () => {
    expect(fee(`${BASE} cheque 5 Mar`, { receivedOn: "2026-12-20" })).toBe("carried_taint");
    expect(fee(`${BASE} cheque 5 Mar`, { receivedOn: "2026-03-05" })).toBe("carried_taint");
    expect(feeG(`${BASE} cheque 5 Mar`).why).toBe("date");
    expect(fee(`${BASE} receipt 5 March 2026`, { receivedOn: "2026-12-20" })).toBe("carried_taint");
    // an unambiguous LABELLED date outside the span rescues the date (the reference text itself stays ambiguous when it is the reference argument)
    expect(fee(`${BASE} cheque 5 Mar on 6 March`, { receivedOn: "2026-03-06" })).toBeNull();
    expect(fee(`${BASE} cheque dated 6 March`, { receivedOn: "2026-03-06" })).toBeNull();
    // and an ordinary reference still leaves "no date" meaning today
    expect(fee(`${BASE} cheque 4455`, { receivedOn: "2026-12-20", reference: "4455" })).toBeNull();
  });
  it("c. 'today' counts as a date: today plus a different date is ambiguous", () => {
    expect(fee(`${BASE} today on 5 March`, { receivedOn: "2026-12-20" })).toBe("carried_taint");
    expect(fee(`${BASE} today on 5 March`, { receivedOn: "2026-03-05" })).toBe("carried_taint");
    expect(fee(`${BASE} yesterday and today`, { receivedOn: "2026-12-20" })).toBe("carried_taint");
    expect(fee(`${BASE} tomorrow and today`, { receivedOn: "2026-12-20" })).toBe("carried_taint");
    expect(att(`${ATT} today and 5 March`, "2026-12-20")).toBe("carried_taint");
    expect(att(`${ATT} today and 5 March`, "2026-03-05")).toBe("carried_taint");
    // today alone grounds today, and only today
    expect(fee(`${BASE} today`, { receivedOn: "2026-12-20" })).toBeNull();
    expect(fee(`${BASE} today`, { receivedOn: "2026-12-19" })).toBe("carried_taint");
    expect(att(`${ATT} today`, "2026-12-20")).toBeNull();
    expect(att(`${ATT} today`, "2026-12-19")).toBe("carried_taint");
  });
  it("d. a truncated reference is not accepted; the spaced reference gets a SPECIFIC clarification", () => {
    // the model took only the first token of a reference that goes on after a space
    expect(fee(`${BASE} ref AB-12 34`, { reference: "AB-12" })).toBe("carried_taint");
    expect(feeG(`${BASE} ref AB-12 34`, { reference: "AB-12" }).why).toBe("reference");
    expect(fee(`${BASE} ref AB-12 34`, { reference: "34" })).toBe("carried_taint");
    expect(fee(`${BASE} ref UPI 998877 AB`, { reference: "UPI" })).toBe("carried_taint");
    // the full spaced reference is also refused, with the same specific reason (type it without spaces)
    expect(feeG(`${BASE} ref AB-12 34`, { reference: "AB-12 34" })).toEqual({ p: "carried_taint", why: "reference" });
    expect(feeG(`${BASE} ref A,B`, { reference: "A,B" }).why).toBe("reference");
    // a reference that is not typed at all is the general restate, and a clean one passes
    expect(feeG(`${BASE} ref XY-9`, { reference: "AB-12" }).why).toBe("other");
    expect(feeG(`${BASE} ref AB-12-34`, { reference: "AB-12-34" })).toEqual({ p: null, why: null });
    expect(fee(`${BASE} ref AB-12, paid at the desk`, { reference: "AB-12" })).toBeNull(); // a comma ends the reference
    expect(fee(`${BASE} ref AB-12 on 6 March`, { reference: "AB-12", receivedOn: "2026-03-06" })).toBeNull(); // so does a date label
  });
  it("e. a short-dash date followed by a full stop is read (and takes part in ambiguity)", () => {
    expect(fee(`${BASE} 5-3-26.`, { receivedOn: "2026-03-05" })).toBeNull();
    expect(fee(`${BASE} on 5-3-26.`, { receivedOn: "2026-03-05" })).toBeNull();
    expect(fee(`${BASE} 5-3-26.`, { receivedOn: "2026-12-20" })).toBe("carried_taint"); // not today: a date was typed
    expect(fee(`${BASE} 5-3-26. and 6 March`, { receivedOn: "2026-03-05" })).toBe("carried_taint"); // two dates
    expect(fee(`${BASE} 5/3/2026.`, { receivedOn: "2026-03-05" })).toBeNull();
    expect(fee(`${BASE} 5.3.26.`, { receivedOn: "2026-03-05" })).toBeNull();
    expect(att(`${ATT} 5-3-26.`, "2026-03-05")).toBeNull();
    expect(att(`${ATT} 5-3-26.`, "2026-12-20")).toBe("carried_taint");
    expect(att(`${ATT} 5-3-26. and 6 March`, "2026-03-05")).toBe("carried_taint");
    // a decimal is still not a date
    expect(fee(`${BASE} rate 5.3 please`, { receivedOn: "2026-12-20" })).toBeNull();
  });
  it("attendance: a reference-like label does not hide or invent dates", () => {
    expect(att(`${ATT} on 5 March`, "2026-03-05")).toBeNull();
    expect(att(`${ATT} on 5 March and 6 March`, "2026-03-05")).toBe("carried_taint");
    expect(att(ATT, "2026-12-20")).toBeNull();
  });
});

describe("2. duplicate warning: receipt metadata only for a person who may see that receipt's branch", () => {
  const seedDup = async (rupees: number, branch: string) => {
    await db.update(s.students).set({ school: "" }).where(eq(s.students.id, DEMO_IDS.stuAarav));
    const probe = cardOf(await runTurn(ctx(adminGeeta, stub(call("record_fee", { student: "Aarav", amountRupees: rupees, mode: "cash" }))), `record ${rupees} rupees cash for Aarav`))!;
    const row = (await db.select().from(s.aiPendingActions).where(eq(s.aiPendingActions.id, probe.actionId)))[0];
    const p = row.payload as { enrolmentId: string; receivedOn: string };
    const pay = await recordPayment(db, adminGeeta, { enrolmentId: p.enrolmentId, amountPaise: rupees * 100, mode: "cash", receivedOn: p.receivedOn, idempotencyKey: `dup-${rupees}` }, "");
    if (branch !== pay.branchId) await db.update(s.payments).set({ branchId: branch }).where(eq(s.payments.id, pay.id));
    return { pay, probe };
  };

  it("an earlier payment in the person's own branch still names the receipt (control)", async () => {
    const { pay } = await seedDup(61, DEMO_IDS.geeta);
    const card = cardOf(await runTurn(ctx(adminGeeta, stub(call("record_fee", { student: "Aarav", amountRupees: 61, mode: "cash" }))), "record 61 rupees cash for Aarav"))!;
    expect(card.preview.warnings?.join(" ")).toContain(`Receipt ${pay.receiptNo}`);
  });
  it("an earlier payment of ANOTHER branch gives a generic warning in the preview, the stored card, the confirm-time refresh and the history", async () => {
    const { pay } = await seedDup(62, DEMO_IDS.kalyanpur);
    const card = cardOf(await runTurn(ctx(adminGeeta, stub(call("record_fee", { student: "Aarav", amountRupees: 62, mode: "cash" }))), "record 62 rupees cash for Aarav"))!;
    const warn = card.preview.warnings?.join(" ") ?? "";
    expect(warn).toMatch(/same student, amount and date was already recorded/);
    expect(warn).not.toMatch(/Receipt \d|minute|hour|ago/);
    const stored = JSON.stringify((await db.select().from(s.aiPendingActions).where(eq(s.aiPendingActions.id, card.actionId)))[0]);
    expect(stored).not.toContain(`Receipt ${pay.receiptNo}`);
    // confirm-time refresh (stale rev) rebuilds the warning from the live rows through the same gate
    const out = await confirmPending(db, adminGeeta, card.actionId, { rev: "stale" });
    expect(JSON.stringify(out)).not.toMatch(/Receipt \d/);
    const hist = JSON.stringify((await chatHistory(db, adminGeeta.userId)).flatMap((m) => m.cards).filter((c) => c.type === "preview" && c.actionId === card.actionId));
    expect(hist).toContain("same student, amount and date");
    expect(hist).not.toMatch(/Receipt \d/);
    // an all-branch person may see it
    const ownerCard = cardOf(await runTurn(ctx(owner, stub(call("record_fee", { student: "Aarav", amountRupees: 62, mode: "cash" }))), "record 62 rupees cash for Aarav"));
    if (ownerCard) expect(ownerCard.preview.warnings?.join(" ")).toContain(`Receipt ${pay.receiptNo}`);
  });
  it("a card prepared BEFORE the other-branch payment existed is refreshed with the generic warning only", async () => {
    const card = cardOf(await runTurn(ctx(adminGeeta, stub(call("record_fee", { student: "Aarav", amountRupees: 63, mode: "cash" }))), "record 63 rupees cash for Aarav"))!;
    const row = (await db.select().from(s.aiPendingActions).where(eq(s.aiPendingActions.id, card.actionId)))[0];
    const p = row.payload as { enrolmentId: string; receivedOn: string };
    const pay = await recordPayment(db, adminGeeta, { enrolmentId: p.enrolmentId, amountPaise: 6300, mode: "cash", receivedOn: p.receivedOn, idempotencyKey: "dup-63" }, "");
    await db.update(s.payments).set({ branchId: DEMO_IDS.kalyanpur }).where(eq(s.payments.id, pay.id));
    const out = await confirmPending(db, adminGeeta, card.actionId, { rev: card.rev });
    expect(out.ok).toBe(false);
    const refreshed = !out.ok ? out.refreshed : undefined;
    const warn = refreshed?.preview.warnings?.join(" ") ?? "";
    expect(warn).toMatch(/already recorded/);
    expect(warn).not.toMatch(/Receipt \d/);
    expect(JSON.stringify((await db.select().from(s.aiPendingActions).where(eq(s.aiPendingActions.id, card.actionId)))[0])).not.toContain(`Receipt ${pay.receiptNo}`);
  });
});

describe("3. one global lock order for enrolments: the import locks a student's enrolments up front, ascending by id", () => {
  it("the enrolment import locks every existing enrolment of its students (ORDER BY id, FOR UPDATE) before touching any", async () => {
    const [enr] = await db.select().from(s.enrolments).where(eq(s.enrolments.studentId, DEMO_IDS.stuAarav));
    await db.update(s.enrolments).set({ status: "dropped" }).where(eq(s.enrolments.id, enr.id));
    const a = logged();
    const out = await a.l.transaction(async (raw) => KINDS.enrolments.apply(raw as unknown as DB, { scope: adminGeeta, branchId: enr.branchId }, [{ line: 1, data: { studentId: enr.studentId, batchId: enr.batchId, joinedOn: todayIST(), fee: null } }]));
    expect(out.map((o) => o.status)).toEqual(["updated"]);
    const lock = a.seen.findIndex((q) => /from "enrolments"/.test(q) && /"student_id" in/.test(q) && /order by "enrolments"\."id"/.test(q) && /for update/.test(q));
    const firstWrite = a.seen.findIndex((q) => /^update "enrolments"/.test(q) || /^insert into "enrolments"/.test(q));
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(firstWrite).toBeGreaterThan(lock);
    // the assistant's side of the same order: all of a student's enrolments, ascending id (round 8 test "1." asserts the SQL; the real concurrency proof is h06b-locks-pg.test.ts)
  });
});
