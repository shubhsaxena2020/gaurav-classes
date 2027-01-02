import { beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, gte, isNull, lt, sql } from "drizzle-orm";
import { createTestDb, schema as s, type DB } from "@/db";
import { fillSampleDays } from "@/db/exam-days";
import { seedExam } from "@/db/seed-exam";
import { addDays, todayIST } from "@/lib/money";
import { ensureOccurrences } from "@/server/occurrences";
import { reconcileSummaries } from "@/server/summaries";

describe("sample centre a week after it was loaded", () => {
  let db: DB;
  const today = todayIST(), loaded = addDays(today, -7);
  beforeAll(async () => {
    db = await createTestDb(false);
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(loaded + "T20:00:00+05:30") });
    try { await seedExam(db); } finally { vi.useRealTimers(); }
    await ensureOccurrences(db, { from: loaded, to: today });
  });

  it("adds the missing classes and instalments once, without touching the earlier ones", async () => {
    const before = { payments: await db.select().from(s.payments), sheets: await db.select().from(s.attendanceSheets) };
    const first = await fillSampleDays(db);
    expect(first.sheets).toBeGreaterThan(40);
    expect(first.receipts).toBeGreaterThan(5);
    const payments = await db.select().from(s.payments), sheets = await db.select().from(s.attendanceSheets);
    expect(payments).toEqual(expect.arrayContaining(before.payments));
    expect(sheets).toEqual(expect.arrayContaining(before.sheets));
    expect(await fillSampleDays(db)).toEqual({ receipts: 0, sheets: 0 });
    const late = await db.select({ id: s.timetableOccurrences.id }).from(s.timetableOccurrences).leftJoin(s.attendanceSheets, eq(s.attendanceSheets.occurrenceId, s.timetableOccurrences.id))
      .where(and(gte(s.timetableOccurrences.date, loaded), lt(s.timetableOccurrences.date, today), eq(s.timetableOccurrences.status, "scheduled"), isNull(s.attendanceSheets.id)));
    expect(late).toEqual([]);
  });

  it("keeps the books right: nobody overpays, some families stay overdue and the summaries agree", async () => {
    const rows = await db.select({ fee: s.enrolments.totalFeePaise, paid: sql<number>`(select coalesce(sum(amount_paise), 0)::int from payments where enrolment_id = enrolments.id)`,
      due: sql<number>`(select coalesce(sum(amount_paise), 0)::int from fee_instalments where enrolment_id = enrolments.id and due_on < ${today})` }).from(s.enrolments);
    expect(rows.every(r => r.paid <= r.fee)).toBe(true);
    expect(rows.filter(r => r.paid < r.due).length).toBeGreaterThan(10);
    expect(rows.filter(r => r.paid < r.due).length).toBeLessThan(90);
    const check = await reconcileSummaries(db);
    expect(check.ok).toBe(true);
    const share = await db.select({ n: sql<number>`count(*)::int`, all: sql<number>`(select sum(roster_size)::int from attendance_sheets where sheet_date > ${loaded})` })
      .from(s.attendanceExceptions).innerJoin(s.attendanceSheets, eq(s.attendanceSheets.id, s.attendanceExceptions.sheetId))
      .where(and(sql`${s.attendanceSheets.sheetDate} > ${loaded}`, eq(s.attendanceExceptions.code, "absent")));
    expect(share[0].n / share[0].all).toBeGreaterThan(0.08);
    expect(share[0].n / share[0].all).toBeLessThan(0.25);
  });
});
