import { and, asc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { addDays, todayIST } from "@/lib/money";
import { saveSheet } from "@/server/attendance";
import { recordPayment } from "@/server/fees";
import { makeScope } from "@/server/scope";
import type { DB } from "./index";
import { attendanceSheets, enrolments, feeInstalments, payments, refunds, students, timetableOccurrences as occ } from "./schema";
import { branchId, desk, enrolmentId, studentId } from "./exam-config";

const scope = makeScope({ ...desk, branchIds: [branchId] });
/** A steady value from 0 to 1, so a repeated or interrupted run marks the same day in the same way. */
const roll = (i: number, date: string) => {
  let h = 2166136261;
  for (const c of i + date) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
};

/**
 * Sample centre only: adds the class days and instalments since the sample was loaded, through the app's own attendance and fee functions.
 * The payment habits continue the ones in exam-history.ts, so the same few families stay overdue. Saved sheets and receipts are never touched,
 * and a run that stops at its time budget is continued by the next one.
 */
export async function fillSampleDays(db: DB, now = new Date(), budgetMs = 45_000) {
  const today = todayIST(now), stop = Date.now() + budgetMs, minutes = (+now - Date.parse(today + "T00:00:00+05:30")) / 60000;
  const learners = new Map(Array.from({ length: 180 }, (_, i) => [studentId(i), i]));
  const fees = new Map(Array.from({ length: 180 }, (_, i) => [enrolmentId(i), i]));
  const sum = (table: typeof payments | typeof refunds) => sql<number>`(select coalesce(sum(x.amount_paise), 0)::int from ${table} x where x.enrolment_id = ${enrolments.id})`;
  const dues = await db.select({ id: enrolments.id, seq: feeInstalments.seq, dueOn: feeInstalments.dueOn, amount: feeInstalments.amountPaise, paid: sum(payments), refunded: sum(refunds) })
    .from(feeInstalments).innerJoin(enrolments, eq(enrolments.id, feeInstalments.enrolmentId))
    .where(and(eq(enrolments.branchId, branchId), eq(enrolments.status, "active"), lte(feeInstalments.dueOn, addDays(today, 5))))
    .orderBy(asc(enrolments.id), asc(feeInstalments.seq));
  const wanted = new Map<string, number>();
  let receipts = 0, sheets = 0;
  for (const d of dues) {
    const i = fees.get(d.id);
    if (i === undefined) continue;
    const total = (wanted.get(d.id) ?? 0) + d.amount;
    wanted.set(d.id, total);
    const on = addDays(d.dueOn, d.seq === 1 ? 0 : -(i % 6));
    const pays = d.seq === 1 || (i % 7 !== 0 && (d.seq === 2 || i % 4 !== 0));
    // Old gaps belong to the sample's overdue families. Only the recent weeks continue.
    if (!pays || on > today || on < addDays(today, -35) || d.paid - d.refunded > total - d.amount || Date.now() > stop) continue;
    const r = await recordPayment(db, scope, { enrolmentId: d.id, amountPaise: d.amount, mode: (["upi", "cash", "upi", "bank", "cash"] as const)[(i + d.seq) % 5],
      receivedOn: on, idempotencyKey: `sample-${d.id}-${d.seq}` });
    if ("replayed" in r && r.replayed) continue;
    receipts++;
    if (on < today) await db.update(payments).set({ createdAt: new Date(on + "T12:00:00+05:30") }).where(eq(payments.id, r.id));
  }

  const open = await db.select({ id: occ.id, batchId: occ.batchId, date: occ.date, endMin: occ.endMin }).from(occ)
    .leftJoin(attendanceSheets, eq(attendanceSheets.occurrenceId, occ.id))
    .where(and(eq(occ.branchId, branchId), gte(occ.date, addDays(today, -35)), lte(occ.date, today), inArray(occ.status, ["scheduled", "extra"]), isNull(attendanceSheets.id)))
    .orderBy(asc(occ.date), asc(occ.startMin));
  const people = open.length ? await db.select({ id: students.id, batchId: enrolments.batchId, joinedOn: enrolments.joinedOn }).from(enrolments)
    .innerJoin(students, eq(students.id, enrolments.studentId))
    .where(and(eq(enrolments.branchId, branchId), eq(enrolments.status, "active"), eq(students.active, true), isNull(students.deletedAt))) : [];
  for (const o of open) {
    // The last classes of the day stay open, as at a real desk.
    if ((o.date === today && o.endMin + 180 > minutes) || Date.now() > stop) continue;
    const absentIds: string[] = [], lateIds: string[] = [];
    const group = people.filter(p => p.batchId === o.batchId && p.joinedOn <= o.date);
    for (const p of group) {
      const i = learners.get(p.id) ?? 1, n = roll(i, o.date);
      if (n < (i % 9 === 8 ? 0.42 : 0.06 + (i % 5) * 0.025)) absentIds.push(p.id);
      else if (n > 0.94) lateIds.push(p.id);
    }
    if (!group.length) continue;
    await saveSheet(db, scope, o.batchId, o.date, { occurrenceId: o.id, absentIds, lateIds, createOnly: true });
    sheets++;
  }
  return { receipts, sheets };
}
