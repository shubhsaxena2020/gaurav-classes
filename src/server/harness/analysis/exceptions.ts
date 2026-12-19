/**
 * The owner "Needs attention" panel (M-01): actionable exception lists, each with provenance and a code-built reason and next step.
 * Admin roles get fee lists; a teacher gets only attendance and low-score lists for their own batches and no fee data at all.
 */
import { sql } from "drizzle-orm";
import { addDays } from "@/lib/money";
import { resolveAudience, type Audience } from "./access";
import { feeCte, OVERDUE_REMINDER_GRACE_DAYS, LIST_CAP, absenceStreaks, lowScores, ABSENCE_STREAK_DAYS } from "./metrics";
import { num, provenance, run, sample, type MetricEnv, type Provenance } from "./types";

export type ExceptionKind = "overdue_fees" | "unpaid_after_reminder" | "absent_streak" | "low_scores";
export type ExceptionItem = { studentId: string; studentName: string; batchId: string; batchName: string; reason: string; action: { kind: "open_student" | "draft_fee_reminder" | "follow_up_absence" | "review_scores"; studentId: string }; /** Sort key shown to the owner. */ amountPaise?: number; days?: number };
export type ExceptionList = { kind: ExceptionKind; title: string; total: number; items: ExceptionItem[]; provenance: Provenance };
export type NeedsAttention = { asOf: string; lists: ExceptionList[]; denied: ExceptionKind[] };

const rupees = (paise: number) => `Rs ${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

async function overdueLists(env: MetricEnv, a: Audience, limit: number): Promise<ExceptionList[]> {
  const grace = addDays(env.today, -OVERDUE_REMINDER_GRACE_DAYS);
  const rows = await run<{ enrolment_id: string; student_id: string; student_name: string; batch_id: string; batch_name: string; overdue: number; days_overdue: number | null; reminded_on: string | null; paid_since: boolean | null }>(
    env.db,
    sql`with ${feeCte(a, env.today)}, od as (
        select c.*, (select max(rm.sent_on) from harness_fee_reminders rm where rm.enrolment_id = c.enrolment_id)::text as reminded_on,
          (select min(x.due_on) from (select fi.due_on, sum(fi.amount_paise) over (order by fi.due_on, fi.seq) as cum from fee_instalments fi where fi.enrolment_id = c.enrolment_id and fi.due_on < ${env.today}::date) x
            where x.cum > greatest(c.paid - c.refunded, 0)) as first_unpaid_due
        from calc c where c.overdue > 0
      )
      select enrolment_id::text, student_id::text, student_name, batch_id::text, batch_name, overdue::float8 as overdue,
        (${env.today}::date - first_unpaid_due)::int as days_overdue, reminded_on,
        case when reminded_on is null then null else exists (select 1 from payments p where p.enrolment_id = od.enrolment_id and p.received_on >= reminded_on::date) end as paid_since
      from od order by overdue desc, student_name, enrolment_id`,
  );
  const mk = (r: (typeof rows)[number], reason: string, kind: ExceptionItem["action"]["kind"]): ExceptionItem => ({
    studentId: r.student_id, studentName: r.student_name, batchId: r.batch_id, batchName: r.batch_name, reason, action: { kind, studentId: r.student_id }, amountPaise: num(r.overdue), days: r.days_overdue ?? undefined,
  });
  const unpaid = rows.filter((r) => r.reminded_on !== null && r.reminded_on <= grace && !r.paid_since);
  const defs = { fee: "Overdue = instalments due before today (IST) less net money received, per active enrolment.", rem: `Overdue fees, a reminder logged on or before ${grace} (at least ${OVERDUE_REMINDER_GRACE_DAYS} days ago), and no payment received since that reminder.` };
  return [
    {
      kind: "overdue_fees", title: "Overdue fees", total: rows.length,
      items: rows.slice(0, limit).map((r) => mk(r, `${rupees(num(r.overdue))} overdue${r.days_overdue ? `, ${r.days_overdue} days` : ""}`, "draft_fee_reminder")),
      provenance: provenance(env, a, { metric: "needs_attention.overdue_fees", version: 1, window: null, sources: [sample("enrolments", rows.length, rows.map((r) => r.enrolment_id))], definition: defs.fee }),
    },
    {
      kind: "unpaid_after_reminder", title: "Unpaid after a reminder", total: unpaid.length,
      items: unpaid.slice(0, limit).map((r) => mk(r, `${rupees(num(r.overdue))} still overdue; reminded on ${r.reminded_on}`, "open_student")),
      provenance: provenance(env, a, { metric: "needs_attention.unpaid_after_reminder", version: 1, window: { from: r0(unpaid) ?? grace, to: grace, tz: "Asia/Kolkata" }, sources: [sample("enrolments", unpaid.length, unpaid.map((r) => r.enrolment_id)), sample("harness_fee_reminders", unpaid.length, [])], definition: defs.rem }),
    },
  ];
}
const r0 = (rows: { reminded_on: string | null }[]): string | null => rows.map((r) => r.reminded_on).filter((x): x is string => !!x).sort()[0] ?? null;

export async function needsAttention(env: MetricEnv, o: { limit?: number; minAbsentDays?: number } = {}): Promise<NeedsAttention> {
  const limit = Math.min(Math.max(o.limit ?? LIST_CAP, 1), 100);
  const lists: ExceptionList[] = [];
  const denied: ExceptionKind[] = [];

  const fees = await resolveAudience(env.db, env.principal, "fees");
  if (fees.ok) lists.push(...(await overdueLists(env, fees.audience, limit)));
  else denied.push("overdue_fees", "unpaid_after_reminder");

  const streak = await absenceStreaks(env, { limit, minDays: o.minAbsentDays ?? ABSENCE_STREAK_DAYS });
  if (streak.ok) {
    lists.push({
      kind: "absent_streak", title: `Absent ${streak.value.minDays}+ class days in a row`, total: streak.value.total,
      items: streak.value.rows.map((r) => ({ studentId: r.studentId, studentName: r.studentName, batchId: r.batchId, batchName: r.batchName, reason: `Absent the last ${r.streakDays} class days (last class ${r.lastClassOn})`, action: { kind: "follow_up_absence" as const, studentId: r.studentId }, days: r.streakDays })),
      provenance: streak.provenance,
    });
  } else denied.push("absent_streak");

  const low = await lowScores(env, { limit });
  if (low.ok) {
    lists.push({
      kind: "low_scores", title: `Latest test below ${low.value.thresholdPercent}%`, total: low.value.total,
      items: low.value.rows.map((r) => ({ studentId: r.studentId, studentName: r.studentName, batchId: r.batchId, batchName: r.batchName, reason: `${r.percent}% on "${r.testTitle}" (${r.submittedOn})`, action: { kind: "review_scores" as const, studentId: r.studentId } })),
      provenance: low.provenance,
    });
  } else denied.push("low_scores");

  return { asOf: env.today, lists, denied };
}

/** Records that a reminder went out (used by the panel's "unpaid after reminder"). Branch and enrolment must be in the caller's fee audience. */
export async function logFeeReminder(env: MetricEnv, o: { enrolmentId: string; sentOn?: string }): Promise<{ ok: boolean; reason?: string }> {
  const acc = await resolveAudience(env.db, env.principal, "fees");
  if (!acc.ok) return { ok: false, reason: acc.reason };
  const rows = await run<{ id: string }>(
    env.db,
    sql`insert into harness_fee_reminders (enrolment_id, branch_id, sent_on, overdue_paise, recorded_by)
      select e.id, e.branch_id, ${o.sentOn ?? env.today}::date, 0, ${env.principal.userId}::uuid from enrolments e where e.id = ${o.enrolmentId}::uuid and ${audienceBranch(acc.audience)} returning id::text`,
  );
  return rows.length ? { ok: true } : { ok: false, reason: "That enrolment is outside your access." };
}
import { audienceCond } from "./access";
const audienceBranch = (a: Audience) => audienceCond(a, "e.branch_id", "e.batch_id");
