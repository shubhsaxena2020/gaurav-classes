/**
 * The owner "Needs attention" panel (M-01): actionable exception lists, each with provenance and a code-built reason and next step.
 * Admin roles get fee, cash and admission lists; a teacher gets only attendance, unmarked-class and low-score lists for their own batches
 * and no fee data at all. All lists are capped IN SQL (count over (), limit); the UI panel reads this server-side, the model-facing tool
 * returns counts only.
 */
import { sql } from "drizzle-orm";
import { addDays, isRealDate } from "@/lib/money";
import { audienceCond, resolveAudience, type Audience } from "./access";
import { feeCte, OVERDUE_REMINDER_GRACE_DAYS, LIST_CAP, absenceStreaks, lowScores, ABSENCE_STREAK_DAYS } from "./metrics";
import { num, provenance, run, sample, type MetricEnv, type Provenance } from "./types";

export type ExceptionKind = "overdue_fees" | "unpaid_after_reminder" | "absent_streak" | "low_scores" | "pending_admissions" | "unclosed_cash" | "unmarked_attendance";
export type ActionKind = "open_student" | "draft_fee_reminder" | "follow_up_absence" | "review_scores" | "review_admission" | "close_cash" | "mark_attendance";
export type ExceptionItem = {
  studentId?: string; studentName?: string; batchId?: string; batchName?: string;
  /** Plain-English line built by code. */
  reason: string;
  action: { kind: ActionKind; studentId?: string };
  amountPaise?: number; days?: number;
};
export type ExceptionList = { kind: ExceptionKind; title: string; total: number; items: ExceptionItem[]; provenance: Provenance };
/** Release 1 signals that have no data source on this branch yet; listed so the panel never silently omits them. */
export const UNAVAILABLE_SIGNALS = ["timetable_conflicts", "certificate_and_correction_requests", "draft_reviews"] as const;
export type NeedsAttention = { asOf: string; lists: ExceptionList[]; denied: ExceptionKind[]; unavailable: readonly string[] };

const rupees = (paise: number) => `Rs ${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const LOOKBACK = 14;

async function feeLists(env: MetricEnv, a: Audience, limit: number): Promise<ExceptionList[]> {
  const grace = addDays(env.today, -OVERDUE_REMINDER_GRACE_DAYS);
  const od = await run<{ enrolment_id: string; student_id: string; student_name: string; batch_id: string; batch_name: string; overdue: number; days_overdue: number | null; total: number }>(
    env.db,
    sql`with ${feeCte(a, env.today)}, top as (
        select calc.*, (count(*) over ())::int as n_rows from calc where overdue > 0 order by overdue desc, student_name, enrolment_id limit ${limit}
      )
      select enrolment_id::text, student_id::text, student_name, batch_id::text, batch_name, overdue::float8 as overdue, n_rows as total,
        (${env.today}::date - (select min(x.due_on) from (select fi.due_on, sum(fi.amount_paise) over (order by fi.due_on, fi.seq) as cum from fee_instalments fi where fi.enrolment_id = top.enrolment_id and fi.due_on < ${env.today}::date) x
          where x.cum > greatest(top.paid - top.refunded, 0)))::int as days_overdue
      from top order by overdue desc, student_name, enrolment_id`,
  );
  // Same-day ordering of a reminder and a payment is unknown (both are dates), so only payments dated AFTER the reminder day clear the follow-up.
  const un = await run<{ enrolment_id: string; student_id: string; student_name: string; batch_id: string; batch_name: string; overdue: number; reminded_on: string; total: number }>(
    env.db,
    sql`with ${feeCte(a, env.today)}, rem as (
        select c.*, (select max(rm.sent_on) from harness_fee_reminders rm where rm.enrolment_id = c.enrolment_id and rm.branch_id = c.branch_id and rm.sent_on <= ${env.today}::date) as reminded_on from calc c where c.overdue > 0
      ), f as (
        select * from rem where reminded_on is not null and reminded_on <= ${grace}::date
          and not exists (select 1 from payments p where p.enrolment_id = rem.enrolment_id and p.received_on > rem.reminded_on and p.received_on <= ${env.today}::date)
      )
      select enrolment_id::text, student_id::text, student_name, batch_id::text, batch_name, overdue::float8 as overdue, reminded_on::text as reminded_on, (count(*) over ())::int as total
      from f order by overdue desc, student_name, enrolment_id limit ${limit}`,
  );
  const item = (r: { student_id: string; student_name: string; batch_id: string; batch_name: string; overdue: number }, reason: string, kind: ActionKind, days?: number): ExceptionItem => ({
    studentId: r.student_id, studentName: r.student_name, batchId: r.batch_id, batchName: r.batch_name, reason, action: { kind, studentId: r.student_id }, amountPaise: num(r.overdue), days,
  });
  return [
    {
      kind: "overdue_fees", title: "Overdue fees", total: od[0]?.total ?? 0,
      items: od.map((r) => item(r, `${rupees(num(r.overdue))} overdue${r.days_overdue ? `, ${r.days_overdue} days` : ""}`, "draft_fee_reminder", r.days_overdue ?? undefined)),
      provenance: provenance(env, a, { metric: "needs_attention.overdue_fees", version: 2, window: null, sources: [sample("enrolments", od[0]?.total ?? 0, od.map((r) => r.enrolment_id))], definition: "Overdue = instalments due before today (IST) less net money received up to today, per active enrolment." }),
    },
    {
      kind: "unpaid_after_reminder", title: "Unpaid after a reminder", total: un[0]?.total ?? 0,
      items: un.map((r) => item(r, `${rupees(num(r.overdue))} still overdue; reminded on ${r.reminded_on}`, "open_student")),
      provenance: provenance(env, a, { metric: "needs_attention.unpaid_after_reminder", version: 2, window: null, sources: [sample("enrolments", un[0]?.total ?? 0, un.map((r) => r.enrolment_id)), { table: "harness_fee_reminders", rows: un[0]?.total ?? 0, ids: [], truncated: false }], definition: `Overdue fees, latest reminder logged on or before ${grace} (at least ${OVERDUE_REMINDER_GRACE_DAYS} days ago), and no payment dated after the reminder day.` }),
    },
  ];
}

async function adminLists(env: MetricEnv, a: Audience, limit: number): Promise<ExceptionList[]> {
  const since = addDays(env.today, -LOOKBACK);
  const yesterday = addDays(env.today, -1);
  const adm = await run<{ id: string; name: string; waiting: number; total: number }>(
    env.db,
    sql`select r.id::text, r.name, (${env.today}::date - (r.created_at at time zone 'Asia/Kolkata')::date)::int as waiting, (count(*) over ())::int as total
      from registration_requests r where r.status = 'pending' and ${audienceCond(a, "r.branch_id", null)} order by r.created_at, r.id limit ${limit}`,
  );
  const cash = await run<{ branch_id: string; day: string; cash: number; total: number }>(
    env.db,
    sql`select g.branch_id::text, g.day::text, g.cash, (count(*) over ())::int as total from (
        select p.branch_id, p.received_on as day, sum(case when p.mode = 'cash' then p.amount_paise else 0 end)::float8 as cash from payments p
        where p.received_on between ${since}::date and ${yesterday}::date and ${audienceCond(a, "p.branch_id", null)}
          and not exists (select 1 from cash_closes cc where cc.branch_id = p.branch_id and cc.close_date = p.received_on) group by 1, 2
      ) g order by g.day desc, g.branch_id limit ${limit}`,
  );
  return [
    {
      kind: "pending_admissions", title: "Admission requests waiting", total: adm[0]?.total ?? 0,
      items: adm.map((r) => ({ studentName: r.name, reason: `Request from ${r.name}, waiting ${r.waiting} days`, action: { kind: "review_admission" as const }, days: r.waiting })),
      provenance: provenance(env, a, { metric: "needs_attention.pending_admissions", version: 1, window: null, sources: [sample("registration_requests", adm[0]?.total ?? 0, adm.map((r) => r.id))], definition: "Registration requests still pending approval." }),
    },
    {
      kind: "unclosed_cash", title: "Days with payments but no cash close", total: cash[0]?.total ?? 0,
      items: cash.map((r) => ({ reason: `${r.day}: ${rupees(num(r.cash))} cash received, day not closed`, action: { kind: "close_cash" as const }, amountPaise: num(r.cash) })),
      provenance: provenance(env, a, { metric: "needs_attention.unclosed_cash", version: 1, window: { from: since, to: yesterday, tz: "Asia/Kolkata" }, sources: [{ table: "payments", rows: cash[0]?.total ?? 0, ids: [], truncated: false }], definition: `Past days (last ${LOOKBACK}) with a payment or refund and no cash_closes row for that branch.` }),
    },
  ];
}

export async function needsAttention(env: MetricEnv, o: { limit?: number; minAbsentDays?: number } = {}): Promise<NeedsAttention> {
  const limit = Math.min(Math.max(o.limit ?? LIST_CAP, 1), 100);
  const lists: ExceptionList[] = [];
  const denied: ExceptionKind[] = [];

  const fees = await resolveAudience(env.db, env.principal, "fees");
  if (fees.ok) lists.push(...(await feeLists(env, fees.audience, limit)), ...(await adminLists(env, fees.audience, limit)));
  else denied.push("overdue_fees", "unpaid_after_reminder", "pending_admissions", "unclosed_cash");

  const streak = await absenceStreaks(env, { limit, minDays: o.minAbsentDays ?? ABSENCE_STREAK_DAYS });
  if (streak.ok) {
    lists.push({
      kind: "absent_streak", title: `Absent ${streak.value.minDays}+ class days in a row`, total: streak.value.total,
      items: streak.value.rows.map((r) => ({ studentId: r.studentId, studentName: r.studentName, batchId: r.batchId, batchName: r.batchName, reason: `Absent the last ${r.streakDays} class days (last class ${r.lastClassOn})`, action: { kind: "follow_up_absence" as const, studentId: r.studentId }, days: r.streakDays })),
      provenance: streak.provenance,
    });
  } else denied.push("absent_streak");

  const att = await resolveAudience(env.db, env.principal, "attendance");
  if (att.ok) {
    const a = att.audience;
    const since = addDays(env.today, -LOOKBACK), yesterday = addDays(env.today, -1);
    const um = await run<{ id: string; batch_id: string; batch_name: string; day: string; subject: string; total: number }>(
      env.db,
      sql`select o.id::text, o.batch_id::text, b.name as batch_name, o.date::text as day, o.subject, (count(*) over ())::int as total
        from timetable_occurrences o join batches b on b.id = o.batch_id and b.deleted_at is null and b.active and ${audienceCond(a, "b.branch_id", "b.id")}
        where o.date between ${since}::date and ${yesterday}::date and o.status = 'scheduled' and o.counts_for_attendance and ${audienceCond(a, "o.branch_id", "o.batch_id")}
          and not exists (select 1 from attendance_sheets sh where sh.occurrence_id = o.id)
        order by o.date desc, o.id limit ${limit}`,
    );
    lists.push({
      kind: "unmarked_attendance", title: "Classes with attendance not marked", total: um[0]?.total ?? 0,
      items: um.map((r) => ({ batchId: r.batch_id, batchName: r.batch_name, reason: `${r.batch_name}${r.subject ? `, ${r.subject}` : ""} on ${r.day}: attendance not marked`, action: { kind: "mark_attendance" as const } })),
      provenance: provenance(env, a, { metric: "needs_attention.unmarked_attendance", version: 1, window: { from: since, to: yesterday, tz: "Asia/Kolkata" }, sources: [sample("timetable_occurrences", um[0]?.total ?? 0, um.map((r) => r.id))], definition: `Scheduled classes in the last ${LOOKBACK} days that count for attendance and have no saved sheet.` }),
    });
  } else denied.push("unmarked_attendance");

  const low = await lowScores(env, { limit });
  if (low.ok) {
    lists.push({
      kind: "low_scores", title: `Latest test below ${low.value.thresholdPercent}%`, total: low.value.total,
      items: low.value.rows.map((r) => ({ studentId: r.studentId, studentName: r.studentName, batchId: r.batchId, batchName: r.batchName, reason: `${r.percent}% on "${r.testTitle}" (${r.submittedOn})`, action: { kind: "review_scores" as const, studentId: r.studentId } })),
      provenance: low.provenance,
    });
  } else denied.push("low_scores");

  return { asOf: env.today, lists, denied, unavailable: UNAVAILABLE_SIGNALS };
}

/**
 * Records that a reminder went out (source for "unpaid after reminder"). The enrolment must be a live, eligible one inside the caller's fee audience,
 * the date must be real and not in the future, and a second record for the same enrolment, day and channel is ignored (idempotent).
 */
export async function logFeeReminder(env: MetricEnv, o: { enrolmentId: string; sentOn?: string; channel?: "whatsapp" | "call" | "sms" }): Promise<{ ok: boolean; duplicate?: boolean; reason?: string }> {
  const sentOn = o.sentOn ?? env.today;
  if (!isRealDate(sentOn) || sentOn > env.today) return { ok: false, reason: "The reminder date must be a real date, not in the future." };
  const acc = await resolveAudience(env.db, env.principal, "fees");
  if (!acc.ok) return { ok: false, reason: acc.reason };
  const rows = await run<{ id: string | null }>(
    env.db,
    sql`with ${feeCte(acc.audience, env.today)}, ins as (
        insert into harness_fee_reminders (enrolment_id, branch_id, sent_on, channel, overdue_paise, recorded_by)
        select c.enrolment_id, c.branch_id, ${sentOn}::date, ${o.channel ?? "whatsapp"}, c.overdue::int, ${env.principal.userId}::uuid from calc c where c.enrolment_id = ${o.enrolmentId}::uuid
        on conflict (enrolment_id, sent_on, channel) do nothing returning id
      )
      select (select id::text from ins) as id, (select count(*)::int from calc where enrolment_id = ${o.enrolmentId}::uuid) as found`,
  ).then((r) => r as unknown as { id: string | null; found: number }[]);
  const r0 = rows[0] as { id: string | null; found: number } | undefined;
  if (!r0 || !r0.found) return { ok: false, reason: "That enrolment is outside your access or has no fee." };
  return r0.id ? { ok: true } : { ok: true, duplicate: true };
}
