import { and, asc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { announcements, batches, branches, closures, homework, tests, timetableOccurrences } from "@/db/schema";
import { addDays } from "@/lib/money";
import type { StudentContext } from "./access";
import { workableBatches } from "./access";
import { familyVisible } from "./announcements";
import { ensureOccurrences, listOccurrences, occurrencesForBatches, type OccurrenceRow } from "./occurrences";
import { branchCond, type Scope } from "./scope";

export type CalKind = "class" | "test" | "closure" | "notice" | "homework";
export type CalEvent = { date: string; kind: CalKind; title: string; detail: string; /** Cancelled, moved and the like: shown struck through. */ off?: boolean; startMin?: number; endMin?: number; href?: string };

export const monthBounds = (month: string) => {
  const from = `${month}-01`;
  const d = new Date(`${from}T00:00:00Z`);
  const to = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
  return { from, to };
};
export const isMonth = (s: unknown): s is string => typeof s === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
/** IST calendar day of an instant. */
const istDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(d);

const classEvent = (o: OccurrenceRow): CalEvent => ({
  date: o.date,
  kind: "class",
  title: `${o.subject || o.batchName}`,
  detail: `${hm(o.startMin)}-${hm(o.endMin)}${o.room ? ` · ${o.room}` : ""} · ${o.batchName}${o.badges.length ? ` · ${o.badges.map((b) => b.text).join(", ")}` : ""}`,
  off: !o.live,
  startMin: o.startMin,
  endMin: o.endMin,
});

/** What one student (or their parent) has in a month: their classes (cancelled ones struck through), tests, holidays, notice deadlines and homework due dates. */
export async function familyCalendar(db: DB, ctx: StudentContext, role: "student" | "parent", month: string): Promise<CalEvent[]> {
  const { from, to } = monthBounds(month);
  const ids = ctx.batchIds;
  const [occ, tst, clo, not, hw] = await Promise.all([
    occurrencesForBatches(db, ids, from, to),
    ids.length ? db.select({ id: tests.id, title: tests.title, startsAt: tests.startsAt, endsAt: tests.endsAt, batchName: batches.name }).from(tests).innerJoin(batches, eq(batches.id, tests.batchId)).where(and(inArray(tests.batchId, ids), eq(tests.status, "published"), isNull(tests.deletedAt), gte(tests.startsAt, new Date(`${addDays(from, -1)}T00:00:00Z`)), lte(tests.startsAt, new Date(`${addDays(to, 1)}T23:59:59Z`)))).limit(200) : [],
    db.select().from(closures).where(and(eq(closures.status, "published"), lte(closures.dateFrom, to), gte(closures.dateTo, from), or(isNull(closures.branchId), eq(closures.branchId, ctx.branchId)))).limit(100),
    db.select({ id: announcements.id, title: announcements.title, expiresAt: announcements.expiresAt }).from(announcements).where(and(familyVisible(ctx, role), gte(announcements.expiresAt, new Date(`${addDays(from, -1)}T00:00:00Z`)), lte(announcements.expiresAt, new Date(`${addDays(to, 1)}T23:59:59Z`)))).limit(100),
    ids.length ? db.select({ id: homework.id, title: homework.title, dueOn: homework.dueOn, subject: homework.subject, batchName: batches.name }).from(homework).innerJoin(batches, eq(batches.id, homework.batchId)).where(and(inArray(homework.batchId, ids), isNull(homework.deletedAt), gte(homework.dueOn, from), lte(homework.dueOn, to))).limit(200) : [],
  ]);
  const out: CalEvent[] = occ.map(classEvent);
  for (const t of tst) out.push({ date: istDay(t.startsAt), kind: "test", title: t.title, detail: `Test · ${t.batchName}`, href: `/learn/tests/${t.id}` });
  for (const c of clo) for (let d = c.dateFrom < from ? from : c.dateFrom; d <= (c.dateTo > to ? to : c.dateTo); d = addDays(d, 1)) out.push({ date: d, kind: "closure", title: c.title, detail: c.kind === "holiday" ? "Holiday, no classes" : "Centre notice" });
  for (const n of not) if (n.expiresAt) out.push({ date: istDay(n.expiresAt), kind: "notice", title: n.title, detail: "Notice ends", href: "/notices" });
  for (const h of hw) out.push({ date: h.dueOn, kind: "homework", title: h.title, detail: `Homework due · ${h.subject || h.batchName}`, href: "/homework" });
  return out.sort((a, b) => a.date.localeCompare(b.date) || (a.startMin ?? 0) - (b.startMin ?? 0));
}

export type StaffDay = { date: string; classes: number; cancelled: number };

/** The branch calendar for staff: per day the number of classes and how many are cancelled or moved away, plus the holidays, tests and homework due dates of the branches (a teacher: of their own batches). */
export async function staffCalendar(db: DB, scope: Scope, month: string): Promise<{ days: StaffDay[]; events: CalEvent[] }> {
  const { from, to } = monthBounds(month);
  if (!["super_admin", "branch_admin", "teacher"].includes(scope.role)) return { days: [], events: [] };
  const mine = scope.role === "teacher" ? (await workableBatches(db, scope)).map((b) => b.id) : null;
  if (mine && !mine.length) return { days: [], events: [] };
  const batchCond = (col: Parameters<typeof inArray>[0]) => (mine ? inArray(col, mine) : undefined);
  await ensureOccurrences(db, { from, to, branchIds: scope.all ? undefined : scope.branchIds });
  const o = timetableOccurrences;
  const counted = await db
    .select({ date: o.date, classes: sql<number>`count(*)::int`, cancelled: sql<number>`(count(*) filter (where ${o.status} in ('cancelled', 'rescheduled')))::int` })
    .from(o)
    .where(and(branchCond(scope, o.branchId), batchCond(o.batchId), gte(o.date, from), lte(o.date, to)))
    .groupBy(o.date)
    .orderBy(asc(o.date));
  const byDay = new Map<string, StaffDay>(counted.map((d) => [d.date, d]));
  const [tst, clo, hw] = await Promise.all([
    db.select({ id: tests.id, title: tests.title, startsAt: tests.startsAt, batchName: batches.name }).from(tests).innerJoin(batches, eq(batches.id, tests.batchId)).where(and(eq(tests.status, "published"), isNull(tests.deletedAt), branchCond(scope, tests.branchId), batchCond(tests.batchId), gte(tests.startsAt, new Date(`${addDays(from, -1)}T00:00:00Z`)), lte(tests.startsAt, new Date(`${addDays(to, 1)}T23:59:59Z`)))).limit(300),
    db.select().from(closures).where(and(eq(closures.status, "published"), lte(closures.dateFrom, to), gte(closures.dateTo, from), scope.all ? undefined : or(isNull(closures.branchId), branchCond(scope, closures.branchId)))).limit(100),
    db.select({ id: homework.id, title: homework.title, dueOn: homework.dueOn, batchName: batches.name }).from(homework).innerJoin(batches, eq(batches.id, homework.batchId)).where(and(isNull(homework.deletedAt), branchCond(scope, homework.branchId), batchCond(homework.batchId), gte(homework.dueOn, from), lte(homework.dueOn, to))).limit(300),
  ]);
  const events: CalEvent[] = [];
  for (const t of tst) {
    const d = istDay(t.startsAt);
    if (d >= from && d <= to) events.push({ date: d, kind: "test", title: t.title, detail: `Test · ${t.batchName}` });
  }
  for (const c of clo) for (let d = c.dateFrom < from ? from : c.dateFrom; d <= (c.dateTo > to ? to : c.dateTo); d = addDays(d, 1)) events.push({ date: d, kind: "closure", title: c.title, detail: c.kind === "holiday" ? "Holiday" : "Centre notice" });
  for (const h of hw) events.push({ date: h.dueOn, kind: "homework", title: h.title, detail: `Homework due · ${h.batchName}`, href: "/homework" });
  return { days: [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)), events: events.sort((a, b) => a.date.localeCompare(b.date)) };
}

/** The staff month as the page shows it: the events plus one "N classes" line per day (and "N cancelled or moved" where there are any). */
export async function staffMonthEvents(db: DB, scope: Scope, month: string): Promise<CalEvent[]> {
  const r = await staffCalendar(db, scope, month);
  return [...r.events, ...r.days.flatMap((d): CalEvent[] => [{ date: d.date, kind: "class", title: `${d.classes} class${d.classes === 1 ? "" : "es"}`, detail: "" }, ...(d.cancelled ? [{ date: d.date, kind: "class" as const, title: `${d.cancelled} cancelled or moved`, detail: "", off: true }] : [])])].sort((a, b) => a.date.localeCompare(b.date));
}

/** Monday of the week containing `date`. */
export const weekStart = (date: string) => addDays(date, -(((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7)));

export async function weekClosures(db: DB, monday: string, scope: Scope | null, branchId?: string) {
  if (!scope && !branchId) return [];
  return db.select({ title: closures.title, from: closures.dateFrom, to: closures.dateTo, kind: closures.kind, branchId: closures.branchId, branch: branches.name })
    .from(closures).leftJoin(branches, eq(branches.id, closures.branchId))
    .where(and(eq(closures.status, "published"), lte(closures.dateFrom, addDays(monday, 6)), gte(closures.dateTo, monday),
      scope?.all ? undefined : or(isNull(closures.branchId), scope ? branchCond(scope, closures.branchId) : eq(closures.branchId, branchId!))));
}

/** A family week: every class of the student's batches Monday to Sunday, cancelled and moved ones kept (the grid strikes them through). */
export async function familyWeek(db: DB, ctx: StudentContext, monday: string): Promise<OccurrenceRow[]> {
  return occurrencesForBatches(db, ctx.batchIds, monday, addDays(monday, 6));
}

/** A staff week, scoped like listOccurrences (admins: their branches; teachers: their own batches). */
export async function staffWeek(db: DB, scope: Scope, monday: string, batchId?: string): Promise<OccurrenceRow[]> {
  return listOccurrences(db, scope, { from: monday, to: addDays(monday, 6), batchId, fullWeek: true });
}


