import { createHash } from "node:crypto";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { aiSourceDocs, batches, branches, enrolments, feePlans, payments, refunds, testQuestions, tests } from "@/db/schema";
import { formatDate, formatINR } from "@/lib/money";
import { desc } from "drizzle-orm";
import type { Scope } from "../../scope";
import { getSheet } from "../../attendance";
import { findDuplicatePhone } from "../../students";
import type { PreviewLines } from "./tools";
import { duplicateWarning } from "./dup-warning";

/**
 * What a preview was showing, as a fingerprint of the live rows behind it, taken from ONE consistent snapshot together with the lines that depend on
 * those rows. The snapshot is read under the same lock the business function takes (a row lock, or the class advisory lock), so what is shown, what is
 * sealed and what is later compared at Confirm are the same state. A different fingerprint at Confirm means the card is stale: it is refreshed and the
 * person confirms again.
 *
 * DENY BY DEFAULT: every write tool must have an entry in BINDINGS. A write tool without one is not prepared and not confirmed.
 */
export type Bound = {
  key: string;
  /** the preview rebuilt from this snapshot (the lines that depend on live state), without a "changed" warning: used when the card is first made */
  render?: (p: PreviewLines) => PreviewLines;
  /** the same plus a warning that the card changed: used when an open card is refreshed */
  refresh?: (p: PreviewLines) => PreviewLines;
  /** the target no longer exists or no longer matches what the preview named: nothing runs */
  gone?: string;
  /** the write can not be prepared against the state as it is now (for example more than the balance) */
  problem?: string;
  /** the write has no binding strategy: refused */
  unbound?: boolean;
  /** the branch this write really touches, derived from the live target rows (null: no single branch, for example a notice to everyone). undefined: not derived. */
  branchId?: string | null;
};
export type BindOpts = { lock: boolean; scope: Scope };
type BindFn = (db: DB, payload: Record<string, unknown>, o: BindOpts) => Promise<Bound>;

const h = (...p: unknown[]) => createHash("sha256").update(p.map(String).join("|")).digest("hex").slice(0, 24);
const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
const withWarning = (p: PreviewLines, drop: (w: string) => boolean, add: string): PreviewLines => ({ ...p, warnings: [...(p.warnings ?? []).filter((w) => !drop(w)), add] });
const gone = (why: string): Bound => ({ key: "gone", gone: why });
const str = (v: unknown) => (typeof v === "string" ? v : "");

const recordFee: BindFn = async (db, payload, o) => {
  if (o.lock) {
    // The 24-hour duplicate lookup below is per STUDENT, so the lock is too: every enrolment row of the student is locked FOR UPDATE in ONE statement, in id order, before the
    // target row is read. GLOBAL ENROLMENT LOCK ORDER: ascending enrolments.id; the enrolment import (import-kinds.ts) locks the same way up front. LOCK ORDER (fees.ts `recordPayment` and the refund path take one enrolment row at a time, never a second one while holding the first, so they cannot form a
    // cycle with this): all of a student's enrolment rows ascending by id, then (refund path only) payment rows before enrolment rows, never the reverse here.
    const [one] = await db.select({ studentId: enrolments.studentId }).from(enrolments).where(eq(enrolments.id, str(payload.enrolmentId)));
    if (one) await db.select({ id: enrolments.id }).from(enrolments).where(eq(enrolments.studentId, one.studentId)).orderBy(asc(enrolments.id)).for("update");
  }
  const q = db.select().from(enrolments).where(eq(enrolments.id, str(payload.enrolmentId)));
  const [enr] = await (o.lock ? q.for("update") : q);
  if (!enr) return gone("This enrolment no longer exists.");
  const [{ paid }] = await db.select({ paid: sql<number>`coalesce(sum(${payments.amountPaise}), 0)::int` }).from(payments).where(eq(payments.enrolmentId, enr.id));
  const [{ refunded }] = await db.select({ refunded: sql<number>`coalesce(sum(${refunds.amountPaise}), 0)::int` }).from(refunds).where(eq(refunds.enrolmentId, enr.id));
  const balance = enr.totalFeePaise - (paid - refunded);
  const amount = Number(payload.amountPaise);
  // The same student, amount and date recorded in the last 24 hours (database clock), read under the enrolment lock the confirm holds. It is part of the card's
  // fingerprint: a card prepared BEFORE that payment existed no longer matches at Confirm, so it is refreshed with this warning (and the person must confirm again,
  // knowing) instead of silently recording the payment twice. A card made after it, which already showed the warning, matches and goes ahead.
  const [dup] = await db.select({ id: payments.id, receiptNo: payments.receiptNo, branchId: payments.branchId, mins: sql<number>`greatest(0, floor(extract(epoch from now() - ${payments.createdAt}) / 60))::int` }).from(payments).where(and(eq(payments.studentId, enr.studentId), eq(payments.amountPaise, amount), eq(payments.receivedOn, str(payload.receivedOn)), sql`${payments.createdAt} > now() - interval '24 hours'`)).orderBy(desc(payments.createdAt)).limit(1);
  // The receipt number and the time are named only when the live gate allows this person that receipt's branch; otherwise a generic warning, so restricted metadata never enters the card.
  const dupWarning = dup ? await duplicateWarning(db, o.scope.userId, dup, str(payload.studentName), amount, str(payload.receivedOn)) : null;
  const render = (p: PreviewLines): PreviewLines => {
    const lines = p.lines.map((l) => (l.label === "Balance after" ? { ...l, value: formatINR(balance - amount) } : l));
    const kept = (p.warnings ?? []).filter((w) => !w.includes("was already recorded"));
    return { ...p, lines, ...(dupWarning || kept.length ? { warnings: dupWarning ? [dupWarning, ...kept] : kept } : {}) };
  };
  return {
    key: h(enr.status, enr.totalFeePaise, paid, refunded, dup?.id ?? ""),
    branchId: enr.branchId,
    problem: balance <= 0 ? "This fee is already fully paid." : amount > balance ? `${formatINR(amount)} is more than the balance due, ${formatINR(balance)}.` : undefined,
    render,
    refresh: (p) => withWarning(render(p), (w) => w.startsWith("The balance changed"), `The balance changed since you first saw this: it is now ${formatINR(balance)} before this payment.`),
  };
};

const publishTest: BindFn = async (db, payload, o) => {
  const q = db.select().from(tests).where(eq(tests.id, str(payload.testId)));
  const [t] = await (o.lock ? q.for("update") : q);
  if (!t || t.deletedAt) return gone("This test no longer exists.");
  // The question REVISIONS, not only their ids: an in-place edit of a body, option or answer changes none of the ids or the test's own timestamp.
  const qs = await db.select().from(testQuestions).where(eq(testQuestions.testId, t.id)).orderBy(asc(testQuestions.ord), asc(testQuestions.id));
  const [b] = await db.select({ name: batches.name, branchId: batches.branchId }).from(batches).where(eq(batches.id, t.batchId));
  const content = qs.map((x) => h(x.id, x.ord, x.type, x.body, JSON.stringify(x.options), JSON.stringify(x.answer), x.explanation, x.marks, x.negative, x.aiFlagged, x.reviewedDigest ?? "")).join(",");
  const render = (p: PreviewLines): PreviewLines => ({
    ...p,
    lines: p.lines.map((l) => (l.label === "Batch" ? { ...l, value: b?.name ?? l.value } : l.label === "Window" ? { ...l, value: `${when(t.startsAt)} to ${when(t.endsAt)}` } : l.label === "Questions" ? { ...l, value: String(qs.length) } : l.label === "Test" ? { ...l, value: t.title } : l)),
  });
  return {
    key: h(t.status, t.batchId, t.branchId, t.title, t.startsAt.toISOString(), t.endsAt.toISOString(), t.updatedAt.toISOString(), content),
    branchId: b?.branchId ?? t.branchId,
    render,
    refresh: (p) => withWarning(render(p), (w) => w.startsWith("This test changed"), "This test changed since you first saw it. Check the batch, window and questions."),
  };
};

const postNotice: BindFn = async (db, payload, o) => {
  const target = str(payload.target);
  if (target === "batch") {
    // Locked (shared) when confirming, so a move or rename of the batch cannot commit between this read and the delivery that resolves the batch again.
    const nq = db.select({ active: batches.active, branchId: batches.branchId, name: batches.name }).from(batches).where(and(eq(batches.id, str(payload.batchId)), isNull(batches.deletedAt)));
    const [b] = await (o.lock ? nq.for("share") : nq);
    if (!b || !b.active) return gone("That batch is no longer active.");
    // The branch the preview was made for travels in the payload: a batch moved to another branch is a different request.
    if (str(payload.branchId) && str(payload.branchId) !== b.branchId) return gone("That batch now belongs to another branch.");
    const render = (p: PreviewLines): PreviewLines => ({ ...p, lines: p.lines.map((l) => (l.label === "To" ? { ...l, value: `${b.name}: students, parents and teachers` } : l)) });
    return { key: h("batch", b.branchId, b.name), branchId: b.branchId, render, refresh: (p) => withWarning(render(p), (w) => w.startsWith("The batch changed"), "The batch changed since you first saw this.") };
  }
  if (target === "branch") {
    const [b] = await db.select({ active: branches.active, name: branches.name }).from(branches).where(and(eq(branches.id, str(payload.branchId)), isNull(branches.deletedAt)));
    if (!b || !b.active) return gone("That branch is no longer active.");
    return { key: h("branch", payload.branchId, b.name), branchId: str(payload.branchId), refresh: (p) => withWarning(p, (w) => w.startsWith("The branch changed"), "The branch changed since you first saw this.") };
  }
  if (target === "all") return { key: "notice:all", branchId: null };
  return { key: "", unbound: true };
};

const addStudent: BindFn = async (db, payload, o) => {
  const branchId = str(payload.branchId);
  const [br] = await db.select({ active: branches.active }).from(branches).where(eq(branches.id, branchId));
  if (!br || !br.active) return gone("That branch is no longer active.");
  const dups = await findDuplicatePhone(db, o.scope, str(payload.phone));
  const warnings = dups.length ? ["This phone number is already used by another student."] : [];
  if (!payload.batchId) {
    const render = (p: PreviewLines): PreviewLines => ({ ...p, warnings });
    return { key: h("add", branchId, dups.length), branchId, render, refresh: render };
  }
  // The enrolment batch and its fee plan are part of what the person approved. The plan in the payload is what will be applied, so a batch whose plan
  // moved to another one since the preview is a different request: refused, not silently applied.
  // Locked (for update, like enrolStudent) so a clerk cannot edit the batch or its fee plan between this comparison and the enrolment that applies the plan.
  const bq = db.select({ active: batches.active, branchId: batches.branchId, name: batches.name, feePlanId: batches.feePlanId, deletedAt: batches.deletedAt }).from(batches).where(eq(batches.id, str(payload.batchId)));
  // FOR UPDATE, the strength enrolStudent takes on this row: a FOR SHARE here that is later upgraded would deadlock two concurrent confirms. Batch first, then plan.
  const [b] = await (o.lock ? bq.for("update") : bq);
  if (!b || !b.active || b.deletedAt) return gone("That batch is no longer active.");
  if (b.branchId !== branchId) return gone("That batch now belongs to another branch.");
  if ((b.feePlanId ?? null) !== (payload.feePlanId ? str(payload.feePlanId) : null)) return gone("The fee plan of that batch changed.");
  const pq = payload.feePlanId ? db.select().from(feePlans).where(eq(feePlans.id, str(payload.feePlanId))) : null;
  const [plan] = pq ? await (o.lock ? pq.for("share") : pq) : [];
  if (payload.feePlanId && (!plan || plan.deletedAt || !plan.active)) return gone("The fee plan of that batch is no longer available.");
  const render = (p: PreviewLines): PreviewLines => ({ ...p, lines: p.lines.map((l) => (l.label === "Enrol in batch" ? { ...l, value: b.name } : l.label === "Fee plan" ? { ...l, value: plan ? `${plan.name}, ${formatINR(plan.totalPaise)}${plan.gstPercent ? ` + ${plan.gstPercent}% GST` : ""}, ${plan.instalments === 1 ? "paid in one instalment" : `${plan.instalments} instalments`}, first due ${plan.firstDueDays === 0 ? "on joining" : `${plan.firstDueDays} days after joining`}${plan.instalments > 1 ? `, then every ${plan.gapDays} days` : ""}` : "none set on this batch" } : l)), warnings });
  const planKey = plan ? [plan.name, plan.totalPaise, plan.gstPercent, plan.instalments, plan.firstDueDays, plan.gapDays, plan.updatedAt.toISOString()].join("/") : "";
  return { key: h("add", branchId, b.name, b.feePlanId ?? "", planKey, dups.length), branchId, render, refresh: render };
};

const markAttendance: BindFn = async (db, payload, o) => {
  const batchId = str(payload.batchId);
  const date = str(payload.date);
  // The same advisory lock a save of this class takes: nobody saves this class's sheet while the snapshot is read and compared.
  if (o.lock) await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`gc-attendance:${batchId}:${date}`}))`);
  let sheet;
  try {
    sheet = await getSheet(db, o.scope, batchId, date);
  } catch {
    return gone("This class is no longer available to you.");
  }
  if (sheet.blocked) return gone(sheet.blocked);
  const changes = Array.isArray(payload.changes) ? (payload.changes as { id: string; name: string; to: string }[]) : [];
  const status = new Map(sheet.rows.map((r) => [r.studentId, r.status as string]));
  // A student who is no longer on the roster is a different request.
  for (const c of changes) if (!status.has(c.id)) return gone(`${c.name} is no longer on this class's roster.`);
  // Each line starts from the status the previous line left the student in (the same student can be named twice).
  const after = new Map(status);
  const shown = changes.map((c) => {
    const from = after.get(c.id)!;
    after.set(c.id, c.to);
    return { name: c.name, from, to: c.to };
  });
  const n = (code: string) => [...after.values()].filter((s) => s === code).length;
  const render = (p: PreviewLines): PreviewLines => ({
    ...p,
    lines: [...p.lines.slice(0, 2), ...shown.map((c) => ({ label: c.name, value: c.from === c.to ? `${c.to} (no change)` : `${c.from} to ${c.to}` })), { label: "Sheet after saving", value: `${n("present")} present, ${n("absent")} absent, ${n("late")} late, ${n("leave")} leave, ${n("medical")} medical` }],
    warnings: sheet.saved ? ["Only the students named above change; everyone else keeps the status on the sheet when you press Confirm."] : [],
  });
  return {
    // Bound to the NAMED students' statuses (and the change asked for): a colleague changing someone else keeps working, because the confirmed write is a
    // patch of the named rows applied inside the class lock. The counts line is rebuilt from the same snapshot.
    key: h("att", batchId, date, changes.map((c) => `${c.id}:${status.get(c.id)}>${c.to}`).join(",")),
    branchId: sheet.batch.branchId,
    render,
    refresh: (p) => withWarning(render(p), (w) => w.startsWith("The sheet changed"), `The sheet changed since you first saw this (${formatDate(date)}). Check the statuses.`),
  };
};

const generateTest: BindFn = async (db, payload) => {
  const [b] = await db.select({ active: batches.active, branchId: batches.branchId, name: batches.name, programmeId: batches.programmeId, deletedAt: batches.deletedAt }).from(batches).where(eq(batches.id, str(payload.batchId)));
  if (!b || !b.active || b.deletedAt) return gone("That batch is no longer active.");
  if (payload.branchId && str(payload.branchId) !== b.branchId) return gone("That batch now belongs to another branch.");
  // The material the generator draws on is part of the request: the source documents of the batch's branch.
  const docs = await db.select({ id: aiSourceDocs.id, status: aiSourceDocs.status, size: aiSourceDocs.sizeBytes, pages: aiSourceDocs.textPages, exam: aiSourceDocs.exam, subject: aiSourceDocs.subjectName }).from(aiSourceDocs).where(and(eq(aiSourceDocs.branchId, b.branchId), isNull(aiSourceDocs.deletedAt))).orderBy(asc(aiSourceDocs.id));
  const render = (p: PreviewLines): PreviewLines => ({ ...p, lines: p.lines.map((l) => (l.label === "Batch" ? { ...l, value: b.name } : l)) });
  return {
    key: h("gen", b.branchId, b.name, b.programmeId, docs.map((d) => [d.id, d.status, d.size, d.pages, d.exam, d.subject].join("/")).join(",")),
    branchId: b.branchId,
    render,
    refresh: (p) => withWarning(render(p), (w) => w.startsWith("The batch or the source papers changed"), "The batch or the source papers changed since you first saw this. Check the details."),
  };
};

const BINDINGS: Record<string, BindFn> = { record_fee: recordFee, publish_test: publishTest, post_notice: postNotice, add_student: addStudent, mark_attendance: markAttendance, generate_test: generateTest };
/** Does this write tool have a binding strategy? (A test pins that every write tool does.) */
export const hasBinding = (tool: string) => Object.hasOwn(BINDINGS, tool);

export async function bindingFor(db: DB, tool: string, payload: Record<string, unknown>, opts: BindOpts): Promise<Bound> {
  const f = hasBinding(tool) ? BINDINGS[tool] : null;
  if (!f) return { key: "", unbound: true };
  return f(db, payload, opts);
}
