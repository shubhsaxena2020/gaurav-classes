import { and, desc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, branches, chapters, contentItems, enrolments, feeInstalments, payments, refunds } from "@/db/schema";
import { addDays, receiptLabel, todayIST } from "@/lib/money";
import type { StudentContext } from "./access";
import { allocateInstalments, overduePaiseFor, type Ledger, type PaymentRow } from "./fees";
import { occurrencesForBatches, type OccurrenceRow } from "./occurrences";

/**
 * Read models for the student home and the parent screens. Every function takes the StudentContext produced by
 * viewerContext (the one gate that proves this login may see this student), never a bare id from a URL.
 */

/** ISO weekday for a YYYY-MM-DD date: Monday = 1 ... Sunday = 7. */
export const isoWeekday = (isoDate: string) => new Date(`${isoDate}T00:00:00Z`).getUTCDay() || 7;

/** Today's classes from the real occurrences, so a cancelled, moved, substituted or extra class shows with its badge (cancelled ones are kept, not dropped). */
export async function todaysClasses(db: DB, ctx: StudentContext, now = new Date()): Promise<OccurrenceRow[]> {
  const today = todayIST(now);
  return occurrencesForBatches(db, ctx.batchIds, today, today);
}

/** Changed classes in the next `days` days after today (cancelled, moved, extra, substitute, room change), for the home screen. */
export async function upcomingChanges(db: DB, ctx: StudentContext, now = new Date(), days = 7): Promise<OccurrenceRow[]> {
  const today = todayIST(now);
  const rows = await occurrencesForBatches(db, ctx.batchIds, addDays(today, 1), addDays(today, days));
  return rows.filter((r) => r.badges.length > 0);
}

/**
 * The home screen's two class lists from ONE read of today and the next `days` days: today's classes (cancelled ones kept, with their badge) and the
 * changed ones after today. Same rows as todaysClasses plus upcomingChanges, one occurrence generation and one query instead of two of each.
 */
export async function homeClasses(db: DB, ctx: StudentContext, now = new Date(), days = 7): Promise<{ classes: OccurrenceRow[]; changes: OccurrenceRow[] }> {
  const today = todayIST(now);
  const rows = await occurrencesForBatches(db, ctx.batchIds, today, addDays(today, days));
  return { classes: rows.filter((r) => r.date === today), changes: rows.filter((r) => r.date > today && r.badges.length > 0) };
}

export type NewContent = { id: string; type: "video" | "notes" | "dpp" | "link"; title: string; chapter: string; batchName: string; at: Date };

/** Newest published items (already live) across the student's batches. */
export async function newContent(db: DB, ctx: StudentContext, now = new Date(), limit = 4): Promise<NewContent[]> {
  if (!ctx.batchIds.length) return [];
  const rows = await db
    .select({ id: contentItems.id, type: contentItems.type, title: contentItems.title, publishAt: contentItems.publishAt,
      createdAt: contentItems.createdAt, chapter: chapters.title, batchName: batches.name })
    .from(contentItems)
    .innerJoin(chapters, eq(chapters.id, contentItems.chapterId))
    .innerJoin(batches, eq(batches.id, contentItems.batchId))
    .where(and(inArray(contentItems.batchId, ctx.batchIds), isNull(contentItems.deletedAt), eq(contentItems.status, "published"), or(isNull(contentItems.publishAt), lte(contentItems.publishAt, now))))
    .orderBy(desc(sql`coalesce(${contentItems.publishAt}, ${contentItems.createdAt})`))
    .limit(limit);
  return rows.map((r) => ({ id: r.id, type: r.type, title: r.title, chapter: r.chapter, batchName: r.batchName, at: r.publishAt ?? r.createdAt }));
}

type FamilyLedger = Pick<Ledger, "studentId" | "enrolmentId" | "batchName" | "instalments" | "discountPaise" | "totalFeePaise" | "netPaidPaise" | "balancePaise"> & {
  payments: Pick<PaymentRow, "id" | "amountPaise" | "mode" | "receivedOn" | "receiptLabel">[];
};
export type FeeView = { overduePaise: number; ledgers: FamilyLedger[]; totalFeePaise: number; paidPaise: number; balancePaise: number; nextDue: { dueOn: string; amountPaise: number; overdue: boolean } | null; upi: { vpa: string; name: string } | null };

function dueDetails(ledgers: Pick<Ledger, "instalments">[]) {
  const open = ledgers.flatMap(l => l.instalments).filter(i => i.status !== "paid").sort((a,b) => a.dueOn.localeCompare(b.dueOn));
  const next = open[0];
  const overduePaise = overduePaiseFor(open);
  return { overduePaise, nextDue: next ? { dueOn: next.dueOn, amountPaise: overduePaise || next.amountPaise - next.paidPaise, overdue: next.status === "overdue" } : null };
}

// The home cards only need the current student's active schedules and net paid amounts.
function familyAccounts(db: DB, ctx: StudentContext) {
  return db.select({
    enrolmentId: enrolments.id, studentId: enrolments.studentId, batchName: batches.name,
    totalFeePaise: enrolments.totalFeePaise, discountPaise: enrolments.discountPaise,
    netPaidPaise: sql<number>`(
      coalesce((select sum(p.amount_paise) from ${payments} p where p.enrolment_id=${enrolments.id} and p.branch_id=${ctx.branchId}),0)
      - coalesce((select sum(r.amount_paise) from ${refunds} r where r.enrolment_id=${enrolments.id} and r.branch_id=${ctx.branchId}),0)
    )::int`,
    schedule: sql<Parameters<typeof allocateInstalments>[0]>`coalesce((select json_agg(json_build_object(
      'id', i.id, 'seq', i.seq, 'dueOn', i.due_on, 'amountPaise', i.amount_paise))
      from ${feeInstalments} i where i.enrolment_id=${enrolments.id} and i.branch_id=${ctx.branchId}), '[]')`,
  }).from(enrolments).innerJoin(batches, eq(batches.id, enrolments.batchId))
    .where(and(eq(enrolments.studentId, ctx.studentId), eq(enrolments.branchId, ctx.branchId), eq(enrolments.status, "active")))
    .orderBy(enrolments.id);
}

export async function homeFees(db: DB, ctx: StudentContext, _userId: string, today = todayIST()) {
  const rows = await familyAccounts(db, ctx);
  const ledgers = rows.map(r => ({ instalments: allocateInstalments(r.schedule, r.netPaidPaise, today) }));
  return { balancePaise: rows.reduce((n,r) => n + r.totalFeePaise - r.netPaidPaise, 0), ...dueDetails(ledgers) };
}

/** Fees for one student: every active enrolment's ledger, the overall balance and all arrears with their oldest due date, or the next instalment when current. */
export async function feeView(db: DB, ctx: StudentContext, _userId: string, today = todayIST()): Promise<FeeView> {
  const [accounts, [b], receipts] = await Promise.all([
    familyAccounts(db, ctx),
    db.select({ vpa: branches.upiVpa, name: branches.upiName, prefix: branches.receiptPrefix })
      .from(branches).where(eq(branches.id, ctx.branchId)),
    db.select({ id: payments.id, enrolmentId: payments.enrolmentId, amountPaise: payments.amountPaise,
      receiptNo: payments.receiptNo, issuedLabel: payments.issuedLabel, mode: payments.mode, receivedOn: payments.receivedOn })
      .from(payments).innerJoin(enrolments, eq(enrolments.id, payments.enrolmentId))
      .where(and(eq(payments.studentId, ctx.studentId), eq(payments.branchId, ctx.branchId),
        eq(enrolments.studentId, ctx.studentId), eq(enrolments.branchId, ctx.branchId), eq(enrolments.status, "active")))
      .orderBy(desc(payments.receivedOn), desc(payments.receiptNo), desc(payments.id)),
  ]);
  const grouped = Map.groupBy(receipts, p => p.enrolmentId);
  const ledgers = accounts.map(({ schedule, ...r }) => ({
    ...r, balancePaise: r.totalFeePaise - r.netPaidPaise,
    instalments: allocateInstalments(schedule, r.netPaidPaise, today),
    payments: (grouped.get(r.enrolmentId) ?? []).slice(0, 500).map(p => ({
      ...p, receiptLabel: p.issuedLabel || receiptLabel(b.prefix, p.receiptNo),
    })),
  }));
  return {
    ledgers, ...dueDetails(ledgers),
    totalFeePaise: ledgers.reduce((s, l) => s + l.totalFeePaise, 0),
    paidPaise: ledgers.reduce((s, l) => s + l.netPaidPaise, 0),
    balancePaise: ledgers.reduce((s, l) => s + l.balancePaise, 0),
    upi: b?.vpa ? { vpa: b.vpa, name: b.name } : null,
  };
}

export async function batchNameMap(db: DB, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await db.select({ id: batches.id, name: batches.name }).from(batches).where(inArray(batches.id, ids));
  return new Map(rows.map((r) => [r.id, r.name]));
}
