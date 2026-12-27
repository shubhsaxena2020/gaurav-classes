import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { announcements, batches, branches, enrolments, notificationEvents, notificationRecipients, programmes, students } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { isRealDate, todayIST } from "@/lib/money";
import { waLink } from "@/lib/whatsapp";
import { notifyAnnouncement } from "./notifications";
import { isUuid, workableBatch, workableBatches, type BatchLite, type StudentContext } from "./access";
import { assertLiveBranch } from "./live-branch";
import { branchCond, type Scope } from "./scope";
import { afterCursor, decodeCursor, finishPage, likePattern, searchText, type Page } from "./paging";

export type AnnouncementTarget = "all" | "branch" | "course" | "batch";
export const ANNOUNCEMENT_CATEGORIES = ["general", "exam", "fee", "holiday", "event"] as const;
export type AnnouncementCategory = (typeof ANNOUNCEMENT_CATEGORIES)[number];
export const CATEGORY_LABEL: Record<AnnouncementCategory, string> = { general: "General", exam: "Exam", fee: "Fee", holiday: "Holiday", event: "Event" };
/** Which logins a notice is for. At least one must be true. */
export type Audience = { students: boolean; parents: boolean; teachers: boolean };
export const EVERYONE: Audience = { students: true, parents: true, teachers: true };
export type AnnouncementInput = {
  target: AnnouncementTarget;
  branchId?: string;
  batchId?: string;
  /** The course (programme) of a "course" notice. */
  programmeId?: string;
  title: string;
  body: string;
  pinned?: boolean;
  category?: AnnouncementCategory;
  audience?: Audience;
  /** Last day the notice is shown (inclusive, Indian time), YYYY-MM-DD. Empty or missing = never expires. */
  expiresOn?: string | null;
};

const targetOf = (a: { branchId: string | null; batchId: string | null; programmeId: string | null }): AnnouncementTarget => (a.batchId ? "batch" : a.programmeId ? "course" : a.branchId ? "branch" : "all");

/** End of the given Indian day. */
const endOfDayIST = (d: string) => new Date(`${d}T23:59:59.999+05:30`);

export async function createAnnouncement(db: DB, scope: Scope, input: AnnouncementInput, ip = "") {
  const title = input.title.trim();
  const body = input.body.trim();
  if (title.length < 2) throw new UserError("Enter a title.");
  if (body.length < 2) throw new UserError("Write the announcement.");
  if (title.length > 120 || body.length > 2000) throw new UserError("That announcement is too long.");
  const category = input.category ?? "general";
  if (!ANNOUNCEMENT_CATEGORIES.includes(category)) throw new UserError("Pick a category.");
  const audience = input.audience ?? EVERYONE;
  if (!audience.students && !audience.parents && !audience.teachers) throw new UserError("Pick who the notice is for: students, parents or teachers.");
  let expiresAt: Date | null = null;
  const expiresOn = (input.expiresOn ?? "").trim();
  if (expiresOn) {
    if (!isRealDate(expiresOn)) throw new UserError("Pick a valid expiry date.");
    if (expiresOn < todayIST()) throw new UserError("The expiry date is in the past.");
    expiresAt = endOfDayIST(expiresOn);
  }
  let branchId: string | null = null;
  let batchId: string | null = null;
  let programmeId: string | null = null;
  if (input.target === "all") {
    if (scope.role !== "super_admin") throw new AuthzError("Only the owner can post to every branch.");
  } else if (input.target === "branch") {
    if (scope.role === "teacher") throw new AuthzError("Teachers post to their batches.");
    if (!input.branchId || !isUuid(input.branchId)) throw new UserError("Pick a branch.");
    await assertLiveBranch(db, scope, input.branchId);
    branchId = input.branchId;
  } else if (input.target === "course") {
    if (scope.role === "teacher") throw new AuthzError("Teachers post to their batches.");
    if (!input.programmeId || !isUuid(input.programmeId)) throw new UserError("Pick a course.");
    const [p] = await db.select({ id: programmes.id }).from(programmes).where(and(eq(programmes.id, input.programmeId), isNull(programmes.deletedAt)));
    if (!p) throw new UserError("Pick a course.");
    programmeId = p.id;
    if (input.branchId) {
      if (!isUuid(input.branchId)) throw new UserError("Pick a branch.");
      await assertLiveBranch(db, scope, input.branchId);
      branchId = input.branchId;
    } else if (scope.role !== "super_admin") {
      throw new UserError("Pick a branch for this course notice.");
    }
  } else {
    const b = await workableBatch(db, scope, input.batchId ?? "");
    if (!b) throw new AuthzError("You can only post to batches you teach or manage.");
    branchId = b.branchId;
    batchId = b.id;
  }
  // The notice, its audit row and its notification event with every recipient row commit together or not at all.
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    const [row] = await tx
      .insert(announcements)
      .values({
        branchId,
        batchId,
        programmeId,
        title,
        body,
        pinned: !!input.pinned && scope.role !== "teacher",
        category,
        forStudents: audience.students,
        forParents: audience.parents,
        forTeachers: audience.teachers,
        expiresAt,
        createdBy: scope.userId,
        createdByName: scope.userName,
      })
      .returning();
    await audit(tx, { userId: scope.userId, userName: scope.userName, branchId, action: "announcement.create", entity: "announcement", entityId: row.id, details: { target: input.target, batchId, programmeId, category, audience, expiresOn: expiresOn || null }, ip });
    await notifyAnnouncement(tx, scope, row);
    return row;
  });
}

export type AnnouncementRow = {
  id: string;
  target: AnnouncementTarget;
  category: AnnouncementCategory;
  branchId: string | null;
  branchName: string;
  batchId: string | null;
  batchName: string;
  programmeId: string | null;
  programmeName: string;
  title: string;
  body: string;
  pinned: boolean;
  audience: Audience;
  expiresAt: Date | null;
  expired: boolean;
  createdByName: string;
  createdAt: Date;
  /** The viewing login's own notification row for this notice (family screens only): the read receipt it can mark. */
  recipientId: string | null;
  read: boolean;
  /** R9: a branch notice from before the centres were merged: families see it only if it was sent to them; staff can republish it to today's audience. */
  audienceFrozen: boolean;
};

const rowSelect = {
  a: announcements,
  branchName: sql<string>`coalesce(${branches.name}, '')`,
  batchName: sql<string>`coalesce(${batches.name}, '')`,
  programmeName: sql<string>`coalesce(${programmes.name}, '')`,
  expired: sql<boolean>`(${announcements.expiresAt} is not null and ${announcements.expiresAt} <= now())`,
};
const mapRow = (r: { a: typeof announcements.$inferSelect; branchName: string; batchName: string; programmeName: string; expired: boolean; recipientId?: string | null; readAt?: Date | null }): AnnouncementRow => ({
  id: r.a.id,
  target: targetOf(r.a),
  category: r.a.category,
  branchId: r.a.branchId,
  branchName: r.branchName,
  batchId: r.a.batchId,
  batchName: r.batchName,
  programmeId: r.a.programmeId,
  programmeName: r.programmeName,
  title: r.a.title,
  body: r.a.body,
  pinned: r.a.pinned,
  audience: { students: r.a.forStudents, parents: r.a.forParents, teachers: r.a.forTeachers },
  expiresAt: r.a.expiresAt,
  expired: r.expired,
  createdByName: r.a.createdByName,
  createdAt: r.a.createdAt,
  recipientId: r.recipientId ?? null,
  read: !!r.readAt,
  audienceFrozen: r.a.audienceFrozen,
});

/**
 * Announcements staff can see: every "all" notice, their branches' notices, and batch notices of batches they work with
 * (a teacher does not see the other batches' notices, nor notices made for students and parents only by somebody else). Expired notices are left out
 * unless asked for; they stay in the database and keep their read counts.
 */
export async function listStaffAnnouncements(db: DB, scope: Scope, opts: { limit?: number; includeExpired?: boolean; category?: AnnouncementCategory; q?: string } | number = {}): Promise<AnnouncementRow[]> {
  const o = typeof opts === "number" ? { limit: opts } : opts;
  const mine = scope.role === "teacher" ? (await workableBatches(db, scope)).map((b) => b.id) : null;
  const rows = await db
    .select(rowSelect)
    .from(announcements)
    .leftJoin(branches, eq(branches.id, announcements.branchId))
    .leftJoin(batches, eq(batches.id, announcements.batchId))
    .leftJoin(programmes, eq(programmes.id, announcements.programmeId))
    .where(
      and(
        isNull(announcements.deletedAt),
        o.includeExpired ? undefined : or(isNull(announcements.expiresAt), sql`${announcements.expiresAt} > now()`),
        o.category ? eq(announcements.category, o.category) : undefined,
        o.q ? or(ilike(announcements.title, likePattern(o.q)), ilike(announcements.body, likePattern(o.q))) : undefined,
        scope.all ? undefined : or(isNull(announcements.branchId), branchCond(scope, announcements.branchId)),
        mine
          ? and(
              or(isNull(announcements.batchId), mine.length ? inArray(announcements.batchId, mine) : sql`false`),
              // A course notice reaches a teacher only if they teach a batch of that course; one made for students and parents only is seen by its author.
              or(isNull(announcements.programmeId), mine.length ? sql`${announcements.programmeId} in (select b2.programme_id from batches b2 where b2.id in (${sql.join(mine.map((id) => sql`${id}::uuid`), sql`, `)}))` : sql`false`),
              or(eq(announcements.forTeachers, true), eq(announcements.createdBy, scope.userId)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(announcements.pinned), desc(announcements.createdAt))
    .limit(o.limit ?? 50);
  return rows.map(mapRow);
}

export type ReadCount = { /** Rows with a login (they can open it). */ recipients: number; opened: number };
export type ReadCounts = { students: ReadCount; parents: ReadCount; teachers: ReadCount; /** Students on the list without a login (reached on WhatsApp only). */ noLogin: number };

/**
 * Read receipts for notices the caller can already see: how many of each kind of login were told and how many opened it. These are the same
 * notification rows the inbox marks read, so an open in the inbox, on the home screen or "Mark all read" is exactly what is counted.
 * Count a parent with multiple linked students once. The staff total includes reception and owners.
 */
export async function readCountsFor(db: DB, ids: string[]): Promise<Map<string, ReadCounts>> {
  const out = new Map<string, ReadCounts>();
  const valid = ids.filter(isUuid);
  if (!valid.length) return out;
  const e = notificationEvents;
  const r = notificationRecipients;
  const rows = await db
    .select({
      announcementId: e.announcementId,
      role: sql<string>`case when ${r.role} = 'admin' then 'teacher' else ${r.role}::text end`,
      recipients: sql<number>`count(distinct ${r.userId})::int`,
      opened: sql<number>`(count(distinct ${r.userId}) filter (where ${r.readAt} is not null))::int`,
      noLogin: sql<number>`(count(*) filter (where ${r.userId} is null))::int`,
    })
    .from(e)
    .innerJoin(r, eq(r.eventId, e.id))
    .where(inArray(e.announcementId, valid))
    .groupBy(e.announcementId, sql`2`);
  for (const x of rows) {
    if (!x.announcementId) continue;
    const c = out.get(x.announcementId) ?? { students: { recipients: 0, opened: 0 }, parents: { recipients: 0, opened: 0 }, teachers: { recipients: 0, opened: 0 }, noLogin: 0 };
    if (x.role === "student") {
      c.students = { recipients: x.recipients, opened: x.opened };
      c.noLogin = x.noLogin;
    } else if (x.role === "parent") c.parents = { recipients: x.recipients, opened: x.opened };
    else if (x.role === "teacher") c.teachers = { recipients: x.recipients, opened: x.opened };
    out.set(x.announcementId, c);
  }
  return out;
}

export async function removeAnnouncement(db: DB, scope: Scope, id: string, ip = "") {
  if (!isUuid(id)) throw new UserError("Announcement not found.");
  const [a] = await db.select().from(announcements).where(and(eq(announcements.id, id), isNull(announcements.deletedAt)));
  if (!a) throw new UserError("Announcement not found.");
  const outside = targetOf(a) === "all" || (targetOf(a) === "course" && !a.branchId) ? scope.role !== "super_admin" : !!a.branchId && !scope.all && !scope.branchIds.includes(a.branchId);
  if (outside) throw new AuthzError();
  if (scope.role === "teacher" && a.createdBy !== scope.userId) throw new AuthzError("You can remove only your own announcements.");
  await db.update(announcements).set({ deletedAt: new Date() }).where(eq(announcements.id, id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: a.branchId, action: "announcement.remove", entity: "announcement", entityId: id, ip });
}

/** Hands a frozen (pre-merge) notice to today's audience under the normal branch, course and batch rules. Admins only; the audit row says who and when. */
export async function republishAnnouncement(db: DB, scope: Scope, id: string, ip = "") {
  if (!isUuid(id)) throw new UserError("Announcement not found.");
  if (scope.role !== "super_admin" && scope.role !== "branch_admin") throw new AuthzError();
  const [a] = await db.select().from(announcements).where(and(eq(announcements.id, id), isNull(announcements.deletedAt)));
  if (!a) throw new UserError("Announcement not found.");
  if (!a.audienceFrozen) throw new UserError("This announcement is already shown to its normal audience.");
  if (a.branchId && !scope.all && !scope.branchIds.includes(a.branchId)) throw new AuthzError();
  await db.update(announcements).set({ audienceFrozen: false }).where(eq(announcements.id, id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: a.branchId, action: "announcement.republish", entity: "announcement", entityId: id, details: { was: "frozen to its original recipients", frozenBranchId: a.frozenBranchId }, ip });
}

/** The conditions that make a notice visible to one student or parent login: audience, branch, course and batch targeting. Expiry is separate (the archive wants the expired ones). */
export function familyVisible(ctx: StudentContext, role: "student" | "parent") {
  return and(
    isNull(announcements.deletedAt),
    role === "parent" ? eq(announcements.forParents, true) : eq(announcements.forStudents, true),
    // R9: a frozen notice (posted to one branch before the R7 merge) reaches only the families that got a notification row when it was posted; those rows are
    // its original audience. With none it stays staff only until republished, so the archive, the home screen and the inbox always agree.
    or(
      eq(announcements.audienceFrozen, false),
      sql`exists (select 1 from notification_events fe join notification_recipients fr on fr.event_id = fe.id where fe.announcement_id = ${announcements.id} and fr.student_id = ${ctx.studentId}::uuid)`,
    ),
    or(
      and(isNull(announcements.branchId), isNull(announcements.batchId), isNull(announcements.programmeId)),
      and(eq(announcements.branchId, ctx.branchId), isNull(announcements.batchId), isNull(announcements.programmeId)),
      ctx.batchIds.length
        ? and(isNull(announcements.batchId), isNotNull(announcements.programmeId), or(isNull(announcements.branchId), eq(announcements.branchId, ctx.branchId)), sql`${announcements.programmeId} in (select b2.programme_id from batches b2 where b2.id in (${sql.join(ctx.batchIds.map((id) => sql`${id}::uuid`), sql`, `)}))`)
        : sql`false`,
      ctx.batchIds.length ? inArray(announcements.batchId, ctx.batchIds) : sql`false`,
    ),
  );
}

/**
 * What one student (or their parent) sees: notices for all branches, for their branch, for a course they are enrolled in and for the batches they are
 * actively enrolled in, that are made for that kind of login (a notice for parents only is not shown to the student's own login) and have not expired.
 * A notice for another batch, course or branch never matches. With a viewer the row also carries that login's own read receipt.
 */
export async function announcementsFor(db: DB, ctx: StudentContext, limit = 5, viewer: { userId?: string; role: "student" | "parent" } = { role: "student" }): Promise<AnnouncementRow[]> {
  const mineRow = viewer.userId ? and(eq(notificationRecipients.userId, viewer.userId), eq(notificationRecipients.studentId, ctx.studentId)) : sql`false`;
  const rows = await db
    .select({ ...rowSelect, recipientId: notificationRecipients.id, readAt: notificationRecipients.readAt })
    .from(announcements)
    .leftJoin(branches, eq(branches.id, announcements.branchId))
    .leftJoin(batches, eq(batches.id, announcements.batchId))
    .leftJoin(programmes, eq(programmes.id, announcements.programmeId))
    .leftJoin(notificationEvents, eq(notificationEvents.announcementId, announcements.id))
    .leftJoin(notificationRecipients, and(eq(notificationRecipients.eventId, notificationEvents.id), mineRow))
    .where(and(familyVisible(ctx, viewer.role), or(isNull(announcements.expiresAt), sql`${announcements.expiresAt} > now()`)))
    .orderBy(desc(announcements.pinned), desc(announcements.createdAt))
    .limit(limit);
  return rows.map(mapRow);
}

export type NoticeBoardOpts = { q?: string; category?: AnnouncementCategory; /** Expired notices instead of current ones. */ archive?: boolean; cursor?: string | null; size?: number };

/**
 * The notice board for one student or parent login: search over title and text, a category filter, and an archive of expired notices.
 * Current notices come unread first, then pinned, then newest; the archive is newest first. Keyset-paged (never more than 50 rows), so a
 * centre with years of notices costs the same on every page. The visibility rules are exactly those of the home screen (familyVisible).
 */
export async function noticeBoard(db: DB, ctx: StudentContext, viewer: { userId: string; role: "student" | "parent" }, opts: NoticeBoardOpts = {}): Promise<Page<AnnouncementRow>> {
  const size = Math.max(1, Math.min(50, opts.size ?? 20));
  const { q } = searchText(opts.q);
  const mineRow = and(eq(notificationRecipients.userId, viewer.userId), eq(notificationRecipients.studentId, ctx.studentId));
  const unread = sql<number>`(case when ${notificationRecipients.id} is not null and ${notificationRecipients.readAt} is null and not ${!!opts.archive} then 1 else 0 end)`;
  const pinned = sql<number>`(case when ${announcements.pinned} and not ${!!opts.archive} then 1 else 0 end)`;
  const created = sql`${announcements.createdAt}`;
  const cur = decodeCursor(opts.cursor, 4);
  const rows = await db
    .select({ ...rowSelect, recipientId: notificationRecipients.id, readAt: notificationRecipients.readAt })
    .from(announcements)
    .leftJoin(branches, eq(branches.id, announcements.branchId))
    .leftJoin(batches, eq(batches.id, announcements.batchId))
    .leftJoin(programmes, eq(programmes.id, announcements.programmeId))
    .leftJoin(notificationEvents, eq(notificationEvents.announcementId, announcements.id))
    .leftJoin(notificationRecipients, and(eq(notificationRecipients.eventId, notificationEvents.id), mineRow))
    .where(
      and(
        familyVisible(ctx, viewer.role),
        opts.archive ? sql`${announcements.expiresAt} is not null and ${announcements.expiresAt} <= now()` : or(isNull(announcements.expiresAt), sql`${announcements.expiresAt} > now()`),
        opts.category ? eq(announcements.category, opts.category) : undefined,
        q ? or(ilike(announcements.title, likePattern(q)), ilike(announcements.body, likePattern(q))) : undefined,
        afterCursor([unread, pinned, created, sql`${announcements.id}`], cur, "desc", ["int", "int", "timestamptz", "uuid"]),
      ),
    )
    .orderBy(desc(unread), desc(pinned), desc(announcements.createdAt), desc(announcements.id))
    .limit(size + 1);
  const page = finishPage(rows.map((r) => ({ row: mapRow(r), u: r.recipientId && !r.readAt && !opts.archive ? 1 : 0 })), size, (m) => [m.u, m.row.pinned && !opts.archive ? 1 : 0, m.row.createdAt.toISOString(), m.row.id]);
  return { ...page, rows: page.rows.map((m) => m.row) };
}

// ---------------------------------------------------------------------------------------------
// WhatsApp share lists: one wa.me link per family of a batch. A person presses each link; nothing is sent by the system.
// ---------------------------------------------------------------------------------------------
export type WaRow = { studentId: string; name: string; sendTo: "guardian" | "student"; link: string | null };

export async function whatsappList(db: DB, scope: Scope, batchId: string, message: string): Promise<{ batch: BatchLite; rows: WaRow[] }> {
  const batch = await workableBatch(db, scope, batchId);
  if (!batch) throw new AuthzError("You can only share to batches you teach or manage.");
  const people = await db
    .select({ id: students.id, name: students.name, phone: students.phone, guardianPhone: students.guardianPhone })
    .from(enrolments)
    .innerJoin(students, eq(students.id, enrolments.studentId))
    .where(and(eq(enrolments.batchId, batchId), eq(enrolments.status, "active"), eq(students.active, true), isNull(students.deletedAt)))
    .orderBy(asc(students.name));
  const text = message.trim().slice(0, 1000);
  const rows = people.map((p): WaRow => {
    const g = text ? waLink(p.guardianPhone, text) : null;
    const s = text && !g ? waLink(p.phone, text) : null;
    return { studentId: p.id, name: p.name, sendTo: g ? "guardian" : "student", link: g ?? s };
  });
  return { batch, rows };
}
