import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, enrolments, homework, homeworkDone, students } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, isRealDate, todayIST } from "@/lib/money";
import { noNul } from "@/lib/utils";
import { isUuid, workableBatch, workableBatches, type StudentContext } from "./access";
import { afterCursor, decodeCursor, finishPage, MAX_EXPORT_PAGE, type Page } from "./paging";
import { branchCond, type Scope } from "./scope";

export type HomeworkInput = { batchId: string; subject: string; title: string; details: string; dueOn: string; linkUrl: string; /** Close submissions the day after the due date. */ lockAfterDue?: boolean };

/** Submissions are closed when a teacher locked the homework by hand, or when it locks itself after its due date and that date has passed. */
export const isHomeworkClosed = (h: { lockedAt: Date | null; lockAfterDue: boolean; dueOn: string }, today = todayIST()) => !!h.lockedAt || (h.lockAfterDue && h.dueOn < today);

/** A teacher assigns homework to one of their batches (an admin to any batch of their branches). */
export async function createHomework(db: DB, scope: Scope, input: HomeworkInput, ip = "") {
  const b = await workableBatch(db, scope, input.batchId);
  if (!b) throw new AuthzError("You can assign homework only to batches you teach or manage.");
  const title = noNul(input.title).trim();
  if (title.length < 3) throw new UserError("Enter a title.");
  if (title.length > 120) throw new UserError("Keep the title under 120 characters.");
  const details = noNul(input.details).trim().slice(0, 1000);
  const link = noNul(input.linkUrl).trim();
  if (link && !/^https:\/\/[^\s]+$/i.test(link)) throw new UserError("The attachment link must start with https://");
  if (link.length > 400) throw new UserError("That link is too long.");
  if (!isRealDate(input.dueOn)) throw new UserError("Pick a due date.");
  if (input.dueOn < todayIST()) throw new UserError("The due date is in the past.");
  const [row] = await db
    .insert(homework)
    .values({ branchId: b.branchId, batchId: b.id, subject: noNul(input.subject).trim().slice(0, 60), title, details, dueOn: input.dueOn, linkUrl: link, lockAfterDue: !!input.lockAfterDue, createdBy: scope.userId, createdByName: scope.userName })
    .returning();
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: b.branchId, action: "homework.create", entity: "homework", entityId: row.id, details: { batchId: b.id, dueOn: row.dueOn, lockAfterDue: row.lockAfterDue }, ip });
  return row;
}

export async function removeHomework(db: DB, scope: Scope, id: string, ip = "") {
  if (!isUuid(id)) throw new UserError("Homework not found.");
  const [h] = await db.select().from(homework).where(and(eq(homework.id, id), isNull(homework.deletedAt), branchCond(scope, homework.branchId)));
  if (!h || !(await workableBatch(db, scope, h.batchId))) throw new UserError("Homework not found.");
  if (scope.role === "teacher" && h.createdBy !== scope.userId) throw new AuthzError("You can remove only homework you assigned.");
  await db.update(homework).set({ deletedAt: new Date() }).where(eq(homework.id, id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: h.branchId, action: "homework.remove", entity: "homework", entityId: id, ip });
}

/** A teacher closes (or reopens) submissions for a homework. Same reach as removing it: a teacher's own homework, any homework of an admin's branches. */
export async function setHomeworkLock(db: DB, scope: Scope, id: string, locked: boolean, ip = "") {
  if (!isUuid(id)) throw new UserError("Homework not found.");
  const [h] = await db.select().from(homework).where(and(eq(homework.id, id), isNull(homework.deletedAt), branchCond(scope, homework.branchId)));
  if (!h || !(await workableBatch(db, scope, h.batchId))) throw new UserError("Homework not found.");
  if (scope.role === "teacher" && h.createdBy !== scope.userId) throw new AuthzError("You can lock only homework you assigned.");
  await db.update(homework).set({ lockedAt: locked ? new Date() : null }).where(eq(homework.id, id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: h.branchId, action: locked ? "homework.lock" : "homework.unlock", entity: "homework", entityId: id, ip });
}

export type StaffHomework = { id: string; batchId: string; batchName: string; subject: string; title: string; details: string; dueOn: string; linkUrl: string; createdByName: string; done: number; total: number; overdue: boolean; mine: boolean; closed: boolean; lockAfterDue: boolean; lockedByHand: boolean };

/** Homework for staff with completion counts (done of enrolled). Newest due date first, keyset-paged. A teacher sees only their batches. */
export async function listStaffHomework(db: DB, scope: Scope, opts: { batchId?: string; cursor?: string | null; size?: number; today?: string } = {}): Promise<Page<StaffHomework>> {
  const size = Math.max(1, Math.min(MAX_EXPORT_PAGE, opts.size ?? 20));
  const today = opts.today ?? todayIST();
  const mine = (await workableBatches(db, scope)).map((b) => b.id);
  if (!mine.length || (opts.batchId && !mine.includes(opts.batchId))) return { rows: [], next: null, size };
  const h = homework;
  const rows = await db
    .select({
      h,
      batchName: batches.name,
      done: sql<number>`(select count(*)::int from ${homeworkDone} d join ${enrolments} e on e.student_id = d.student_id and e.batch_id = ${h.batchId} and e.status = 'active' where d.homework_id = ${h.id})`,
    })
    .from(h)
    .innerJoin(batches, eq(batches.id, h.batchId))
    .where(and(isNull(h.deletedAt), inArray(h.batchId, opts.batchId ? [opts.batchId] : mine), afterCursor([sql`${h.dueOn}`, sql`${h.id}`], decodeCursor(opts.cursor, 2), "desc", ["date", "uuid"])))
    .orderBy(desc(h.dueOn), desc(h.id))
    .limit(size + 1);
  const page = finishPage(rows, size, (r) => [r.h.dueOn, r.h.id]);
  // Enrolled students per batch, counted once for the batches on this page (a page has few batches; a count per row cost 0.3 ms each, 80 ms for an export chunk).
  const batchIds = [...new Set(page.rows.map((r) => r.h.batchId))];
  const totals = new Map<string, number>();
  if (batchIds.length) {
    const t = await db
      .select({ batchId: enrolments.batchId, n: sql<number>`count(*)::int` })
      .from(enrolments)
      .innerJoin(students, eq(students.id, enrolments.studentId))
      .where(and(inArray(enrolments.batchId, batchIds), eq(enrolments.status, "active"), eq(students.active, true), isNull(students.deletedAt)))
      .groupBy(enrolments.batchId);
    for (const x of t) totals.set(x.batchId, x.n);
  }
  return { ...page, rows: page.rows.map((r0) => ({ ...r0, total: totals.get(r0.h.batchId) ?? 0 })).map((r) => ({ id: r.h.id, batchId: r.h.batchId, batchName: r.batchName, subject: r.h.subject, title: r.h.title, details: r.h.details, dueOn: r.h.dueOn, linkUrl: r.h.linkUrl, createdByName: r.h.createdByName, done: r.done, total: r.total, overdue: r.h.dueOn < today && r.done < r.total, mine: r.h.createdBy === scope.userId, closed: isHomeworkClosed(r.h, today), lockAfterDue: r.h.lockAfterDue, lockedByHand: !!r.h.lockedAt })) };
}

export type FamilyHomework = { id: string; batchName: string; subject: string; title: string; details: string; dueOn: string; linkUrl: string; done: boolean; overdue: boolean; /** Submissions are closed: the student can no longer change "done". */ closed: boolean };

/** Homework of the student's batches from the last 60 days on (and anything still to come). Open and overdue first, nearest due date first; done ones last. */
export async function familyHomework(db: DB, ctx: StudentContext, today = todayIST(), limit = 60): Promise<FamilyHomework[]> {
  if (!ctx.batchIds.length) return [];
  const rows = await db
    .select({ h: homework, batchName: batches.name, doneAt: homeworkDone.doneAt })
    .from(homework)
    .innerJoin(batches, eq(batches.id, homework.batchId))
    .leftJoin(homeworkDone, and(eq(homeworkDone.homeworkId, homework.id), eq(homeworkDone.studentId, ctx.studentId)))
    .where(and(inArray(homework.batchId, ctx.batchIds), isNull(homework.deletedAt), gte(homework.dueOn, addDays(today, -60))))
    .orderBy(sql`(${homeworkDone.doneAt} is not null)`, homework.dueOn, homework.id)
    .limit(Math.min(limit, 100));
  return rows.map((r) => ({ id: r.h.id, batchName: r.batchName, subject: r.h.subject, title: r.h.title, details: r.h.details, dueOn: r.h.dueOn, linkUrl: r.h.linkUrl, done: !!r.doneAt, overdue: !r.doneAt && r.h.dueOn < today, closed: isHomeworkClosed(r.h, today) }));
}

/** A student marks a homework of their own batch done (or not done). Parents only look: the child does the marking. */
export async function setHomeworkDone(db: DB, ctx: StudentContext, role: string, homeworkId: string, done: boolean, today = todayIST()) {
  if (role !== "student") throw new AuthzError("Your child marks homework done from their own login.");
  if (!isUuid(homeworkId)) throw new UserError("Homework not found.");
  const [h] = await db.select().from(homework).where(and(eq(homework.id, homeworkId), isNull(homework.deletedAt)));
  if (!h || !ctx.batchIds.includes(h.batchId)) throw new UserError("Homework not found.");
  if (isHomeworkClosed(h, today)) throw new UserError("Submissions for this homework are closed.");
  if (done) await db.insert(homeworkDone).values({ homeworkId, studentId: ctx.studentId }).onConflictDoNothing();
  else await db.delete(homeworkDone).where(and(eq(homeworkDone.homeworkId, homeworkId), eq(homeworkDone.studentId, ctx.studentId)));
}

/** Who has not finished a homework yet (names), for the teacher. The homework must be in a batch the caller works with. */
export async function pendingStudents(db: DB, scope: Scope, homeworkId: string, limit = 100): Promise<{ homeworkTitle: string; names: string[] } | null> {
  if (!isUuid(homeworkId)) return null;
  const [h] = await db.select().from(homework).where(and(eq(homework.id, homeworkId), isNull(homework.deletedAt)));
  if (!h || !(await workableBatch(db, scope, h.batchId))) return null;
  const rows = await db
    .select({ name: students.name })
    .from(enrolments)
    .innerJoin(students, eq(students.id, enrolments.studentId))
    .leftJoin(homeworkDone, and(eq(homeworkDone.homeworkId, h.id), eq(homeworkDone.studentId, students.id)))
    .where(and(eq(enrolments.batchId, h.batchId), eq(enrolments.status, "active"), eq(students.active, true), isNull(students.deletedAt), isNull(homeworkDone.doneAt)))
    .orderBy(students.name)
    .limit(Math.min(limit, 200));
  return { homeworkTitle: h.title, names: rows.map((r) => r.name) };
}
