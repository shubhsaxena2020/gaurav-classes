import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, liveClasses, liveWa, liveWaConsent, notificationEvents, notificationRecipients, students } from "@/db/schema";
import { liveAudience, queueWhatsapp } from "./live-whatsapp";
import { audit } from "@/lib/audit";
import { UserError } from "@/lib/errors";
import { normalizePhone } from "@/lib/phone";
import { todayIST } from "@/lib/money";
import { waLink } from "@/lib/whatsapp";
import { isUuid } from "./access";
import { members } from "./live-members";
import { enqueuePush } from "./push";
import { afterCursor, decodeCursor, finishPage, pageSize, type Page } from "./paging";
import { branchCond, type Scope } from "./scope";

/**
 * Notification centre (ERP-STUDY 3.5). Publishing a schedule change or an announcement writes ONE event and the recipient rows in the same
 * transaction, set-based (INSERT ... SELECT, never a loop per student): one row per affected student (the family-level row, with or without a login),
 * one per linked parent and one per teacher. Everything after that reads these rows: the in-app inbox, the unread badge on the home screen and the
 * staff "not yet informed" WhatsApp list. Live classes can also queue approved templates for consenting families.
 */
type Kind = (typeof notificationEvents.$inferInsert)["kind"];
type Actor = { userId: string; userName: string };

export type EventInput = {
  id?: string;
  liveClassId?: string;
  kind: Kind;
  branchId: string | null;
  batchId?: string | null;
  exceptionId?: string | null;
  announcementId?: string | null;
  occurrenceId?: string | null;
  resultOccurrenceId?: string | null;
  startsOn?: string | null;
  version?: number;
  /** Phase C: the closure or bulk change this notice belongs to. */
  closureId?: string | null;
  bulkId?: string | null;
  title: string;
  body: string;
};

const uuidList = (ids: string[]) => sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `);
const MAX_BODY = 2000;

/** Confirmed, individual inbox reminder. No broadcast audience or external push. */
export async function remindFamily(tx: DB, actor: Scope, branchId: string, studentId: string, title: string, body: string) {
  if (actor.role !== "super_admin") throw new UserError("Only the owner can send this reminder.");
  const eventId = await insertEvent(tx, actor, { kind: "announcement", branchId, title, body });
  await fanOutFamilies(tx, eventId, sql`s.id = ${studentId}::uuid and s.branch_id = ${branchId}::uuid`);
}

/** The event row. Always called inside the transaction that makes the change. */
async function insertEvent(tx: DB, actor: Actor, e: EventInput): Promise<string> {
  const [row] = await tx
    .insert(notificationEvents)
    .values({
      id: e.id,
      kind: e.kind,
      liveClassId: e.liveClassId,
      branchId: e.branchId,
      batchId: e.batchId ?? null,
      exceptionId: e.exceptionId ?? null,
      announcementId: e.announcementId ?? null,
      occurrenceId: e.occurrenceId ?? null,
      resultOccurrenceId: e.resultOccurrenceId ?? null,
      startsOn: e.startsOn ?? null,
      version: e.version ?? 1,
      closureId: e.closureId ?? null,
      bulkId: e.bulkId ?? null,
      title: e.title.slice(0, 160),
      body: e.body.slice(0, MAX_BODY),
      createdBy: actor.userId,
      createdByName: actor.userName,
    })
    .returning({ id: notificationEvents.id });
  return row.id;
}

/**
 * Student rows for `eventId`, then one parent row per parent link of those students. `students` is the audience as a SQL condition on `s`.
 * Both statements are idempotent (the unique constraint swallows a repeat), so running a fan-out twice adds nothing.
 */
async function fanOutFamilies(tx: DB, eventId: string, audience: ReturnType<typeof sql>, who: { students: boolean; parents: boolean } = { students: true, parents: true }) {
  // The student row is the family-level row (it carries "seen" and the WhatsApp state) and always exists. When the notice is not for the student's own
  // login the row has no user, exactly like a student who has no login, so it never shows in that student's inbox or unread count.
  await tx.execute(sql`
    insert into notification_recipients (event_id, role, user_id, student_id, branch_id)
    select ${eventId}::uuid, 'student', ${who.students ? sql`s.user_id` : sql`null::uuid`}, s.id, s.branch_id
    from students s
    where s.active and s.deleted_at is null and ${audience}
    on conflict do nothing`);
  if (!who.parents) return;
  await tx.execute(sql`
    insert into notification_recipients (event_id, role, user_id, student_id, branch_id)
    select r.event_id, 'parent', pl.parent_user_id, r.student_id, r.branch_id
    from notification_recipients r
    join parent_links pl on pl.student_id = r.student_id
    join users u on u.id = pl.parent_user_id and u.active and u.deleted_at is null
    where r.event_id = ${eventId}::uuid and r.role = 'student'
    on conflict do nothing`);
}

/** Teacher rows for explicit teacher ids (the person who made the change already knows, so they get none). */
async function fanOutTeachers(tx: DB, eventId: string, branchId: string | null, actor: Actor, teacherIds: string[]) {
  const ids = [...new Set(teacherIds)].filter((id) => id !== actor.userId);
  if (!ids.length) return;
  await tx.execute(sql`
    insert into notification_recipients (event_id, role, user_id, student_id, branch_id)
    select ${eventId}::uuid, 'teacher', u.id, null,
           coalesce(${branchId}::uuid, (select ub.branch_id from user_branches ub where ub.user_id = u.id order by ub.branch_id limit 1))
    from users u
    where u.id in (${uuidList(ids)}) and u.role = 'teacher' and u.active and u.deleted_at is null
      and coalesce(${branchId}::uuid, (select ub.branch_id from user_branches ub where ub.user_id = u.id order by ub.branch_id limit 1)) is not null
    on conflict do nothing`);
}

/**
 * A published change to one class: one event, a row for every student on the batch roster that day, each linked parent, and the given teachers.
 * Students who join after the class date are not told about it.
 */
export async function notifyClassChange(tx: DB, actor: Actor, e: EventInput & { batchId: string; startsOn: string }, teacherIds: string[]) {
  const eventId = await insertEvent(tx, actor, e);
  const live = !!e.liveClassId || e.kind === "class_started" || e.kind === "class_planned";
  const audience = members(sql`${e.batchId}::uuid`, sql`${live ? todayIST() : e.startsOn}::date`, sql`${live}::boolean`);
  await fanOutFamilies(tx, eventId, sql`s.branch_id = ${e.branchId}::uuid and (s.id, s.branch_id) in ${audience}`, { students: true, parents: e.kind !== "class_started" });
  await fanOutTeachers(tx, eventId, e.branchId, actor, teacherIds);
  if (e.liveClassId) await queueWhatsapp(tx, eventId);
  await enqueuePush(tx, [eventId]);
  return eventId;
}

/**
 * Phase C, a closure (or its undo): ONE event for the whole closure, however many classes it cancelled. The audience is every active student
 * enrolled in a batch that has at least one class cancelled by this closure (by closure_id, so it also covers classes generated later), once each,
 * plus their parents and the teachers of those classes. A student in several affected batches still gets exactly one row.
 */
export async function notifyClosure(tx: DB, actor: Actor, e: { kind: Kind; closureId: string; branchId: string | null; title: string; body: string; startsOn: string; endsOn: string; teacherIds: string[] }) {
  const eventId = await insertEvent(tx, actor, { kind: e.kind, branchId: e.branchId, closureId: e.closureId, startsOn: e.startsOn, title: e.title, body: e.body });
  await fanOutFamilies(
    tx,
    eventId,
    sql`exists (select 1 from enrolments en where en.student_id = s.id and en.status = 'active' and en.joined_on <= ${e.endsOn}::date
      and en.batch_id in (select o.batch_id from timetable_exceptions x join timetable_occurrences o on o.id = x.occurrence_id where x.closure_id = ${e.closureId}::uuid))`,
  );
  await fanOutTeachers(tx, eventId, e.branchId, actor, e.teacherIds);
  await enqueuePush(tx, [eventId]);
  return eventId;
}

export type BulkNotice = { batchId: string; kind: Kind; title: string; body: string; startsOn: string; endsOn: string; teacherIds: string[] };

/**
 * Phase C, a bulk change (or its undo): one event per affected BATCH, not one per class. Each carries the list of that batch's changed classes, so a
 * family reads one message with exactly the classes that concern it; every active student of the batch gets one row however many classes moved (a
 * student in two affected batches gets one per batch, each with different content). All inserts are set-based: one statement for the events, one
 * for the students, one for the parents, one for the teachers, however many batches there are.
 */
export async function notifyBulk(tx: DB, actor: Actor, b: { bulkId: string; branchId: string }, notices: BulkNotice[]) {
  if (!notices.length) return [];
  const events = await tx
    .insert(notificationEvents)
    .values(
      notices.map((n) => ({
        kind: n.kind,
        branchId: b.branchId,
        batchId: n.batchId,
        bulkId: b.bulkId,
        startsOn: n.startsOn,
        title: n.title.slice(0, 160),
        body: n.body.slice(0, MAX_BODY),
        createdBy: actor.userId,
        createdByName: actor.userName,
      })),
    )
    .returning({ id: notificationEvents.id, batchId: notificationEvents.batchId });
  const eventOf = new Map(events.map((e) => [e.batchId, e.id]));
  const rows = notices.map((n) => ({ ...n, eventId: eventOf.get(n.batchId)! }));
  const list = sql.join(rows.map((r) => sql`(${r.eventId}::uuid, ${r.batchId}::uuid, ${r.endsOn}::date)`), sql`, `);
  await tx.execute(sql`
    insert into notification_recipients (event_id, role, user_id, student_id, branch_id)
    select ev.event_id, 'student', s.user_id, s.id, s.branch_id
    from (values ${list}) ev(event_id, batch_id, ends_on)
    join enrolments en on en.batch_id = ev.batch_id and en.status = 'active' and en.joined_on <= ev.ends_on
    join students s on s.id = en.student_id and s.active and s.deleted_at is null
    on conflict do nothing`);
  await tx.execute(sql`
    insert into notification_recipients (event_id, role, user_id, student_id, branch_id)
    select r.event_id, 'parent', pl.parent_user_id, r.student_id, r.branch_id
    from notification_recipients r
    join parent_links pl on pl.student_id = r.student_id
    join users u on u.id = pl.parent_user_id and u.active and u.deleted_at is null
    where r.event_id in (${sql.join(rows.map((r) => sql`${r.eventId}::uuid`), sql`, `)}) and r.role = 'student'
    on conflict do nothing`);
  const teacherPairs = rows.flatMap((r) => [...new Set(r.teacherIds)].filter((t) => t !== actor.userId).map((t) => sql`(${r.eventId}::uuid, ${t}::uuid)`));
  if (teacherPairs.length) {
    await tx.execute(sql`
      insert into notification_recipients (event_id, role, user_id, student_id, branch_id)
      select tp.event_id, 'teacher', u.id, null, ${b.branchId}::uuid
      from (values ${sql.join(teacherPairs, sql`, `)}) tp(event_id, teacher_id)
      join users u on u.id = tp.teacher_id and u.role = 'teacher' and u.active and u.deleted_at is null
      on conflict do nothing`);
  }
  await enqueuePush(tx, rows.map((r) => r.eventId));
  return rows.map((r) => r.eventId);
}

/**
 * A new announcement. Audience = the same people announcementsFor shows it to: every actively enrolled student of the target (a batch, a branch, or
 * everyone), their parents, and the teachers of that batch / branch / everywhere.
 */
export async function notifyAnnouncement(
  tx: DB,
  actor: Actor,
  a: { id: string; branchId: string | null; batchId: string | null; title: string; body: string; programmeId?: string | null; forStudents?: boolean; forParents?: boolean; forTeachers?: boolean },
) {
  const forStudents = a.forStudents ?? true;
  const forParents = a.forParents ?? true;
  const forTeachers = a.forTeachers ?? true;
  const programmeId = a.programmeId ?? null;
  const eventId = await insertEvent(tx, actor, { kind: "announcement", branchId: a.branchId, batchId: a.batchId, announcementId: a.id, title: a.title, body: a.body });
  if (forStudents || forParents) {
    await fanOutFamilies(
      tx,
      eventId,
      sql`${a.branchId ? sql`s.branch_id = ${a.branchId}::uuid` : sql`true`} and exists (select 1 from enrolments en ${programmeId ? sql`join batches bb on bb.id = en.batch_id and bb.programme_id = ${programmeId}::uuid and bb.deleted_at is null` : sql``} where en.student_id = s.id and en.status = 'active' ${a.batchId ? sql`and en.batch_id = ${a.batchId}::uuid` : sql``})`,
      { students: forStudents, parents: forParents },
    );
  }
  if (!forTeachers) {
    await enqueuePush(tx, [eventId]);
    return eventId;
  }
  // Batch and course staff are their assigned teachers. General staff notices also reach
  // the owner and reception at the addressed branches, excluding the sender.
  if (!a.batchId && !programmeId) {
    await tx.execute(sql`
      insert into notification_recipients (event_id, role, user_id, student_id, branch_id)
      select ${eventId}::uuid, 'admin', u.id, null, b.id
      from users u cross join lateral (
        select br.id from branches br where br.deleted_at is null
          ${a.branchId ? sql`and br.id = ${a.branchId}::uuid` : sql``}
          and (u.role = 'super_admin' or exists (select from user_branches ub where ub.user_id = u.id and ub.branch_id = br.id))
        order by br.id limit 1
      ) b
      where u.role in ('super_admin','branch_admin') and u.active and u.deleted_at is null and u.id <> ${actor.userId}::uuid
      on conflict do nothing`);
  }
  const teachers = a.batchId
    ? sql`select bt.teacher_id as id from batch_teachers bt where bt.batch_id = ${a.batchId}::uuid`
    : programmeId
      ? sql`select bt.teacher_id as id from batch_teachers bt join batches b3 on b3.id = bt.batch_id and b3.programme_id = ${programmeId}::uuid and b3.deleted_at is null ${a.branchId ? sql`and b3.branch_id = ${a.branchId}::uuid` : sql``}`
      : a.branchId
        ? sql`select ub.user_id as id from user_branches ub where ub.branch_id = ${a.branchId}::uuid`
        : sql`select u2.id from users u2 where u2.role = 'teacher'`;
  await tx.execute(sql`
    insert into notification_recipients (event_id, role, user_id, student_id, branch_id)
    select ${eventId}::uuid, 'teacher', u.id, null,
           coalesce(${a.branchId}::uuid, (select ub.branch_id from user_branches ub where ub.user_id = u.id order by ub.branch_id limit 1))
    from users u
    where u.id in (${teachers}) and u.role = 'teacher' and u.active and u.deleted_at is null and u.id <> ${actor.userId}::uuid
      and coalesce(${a.branchId}::uuid, (select ub.branch_id from user_branches ub where ub.user_id = u.id order by ub.branch_id limit 1)) is not null
    on conflict do nothing`);
  await enqueuePush(tx, [eventId]);
  return eventId;
}

/**
 * Phase H, a new leave / correction / certificate / complaint request: one event, one row for every admin of the branch and the owner (role "admin"),
 * and one for each given teacher. The requester gets nothing (they just sent it). These events are not "notices" and never appear in Sent notices.
 */
export async function notifyRequestNew(tx: DB, actor: Actor, e: { branchId: string; title: string; body: string; teacherIds: string[] }) {
  const eventId = await insertEvent(tx, actor, { kind: "request_new", branchId: e.branchId, title: e.title, body: e.body });
  await tx.execute(sql`
    insert into notification_recipients (event_id, role, user_id, student_id, branch_id)
    select ${eventId}::uuid, 'admin', u.id, null, ${e.branchId}::uuid
    from users u
    where u.active and u.deleted_at is null
      and (u.role = 'super_admin' or (u.role = 'branch_admin' and exists (select 1 from user_branches ub where ub.user_id = u.id and ub.branch_id = ${e.branchId}::uuid)))
    on conflict do nothing`);
  await fanOutTeachers(tx, eventId, e.branchId, actor, e.teacherIds);
  await enqueuePush(tx, [eventId]);
  return eventId;
}

/** Phase H, a decision: one event and one row, for the login that asked (a student for themselves, or a parent, labelled with the child). */
export async function notifyRequestDecided(tx: DB, actor: Actor, e: { branchId: string; requesterId: string; studentId: string; title: string; body: string }) {
  const eventId = await insertEvent(tx, actor, { kind: "request_decided", branchId: e.branchId, title: e.title, body: e.body });
  await tx.execute(sql`
    insert into notification_recipients (event_id, role, user_id, student_id, branch_id)
    select ${eventId}::uuid, case when u.role = 'parent' then 'parent' else 'student' end::notification_role, u.id, ${e.studentId}::uuid, ${e.branchId}::uuid
    from users u
    where u.id = ${e.requesterId}::uuid and u.active and u.deleted_at is null
    on conflict do nothing`);
  await enqueuePush(tx, [eventId]);
  return eventId;
}

/**
 * R6, a homework due-date reminder: one event, a row for every active student of the batch who has not marked it done, and each of their linked parents.
 * Not a notice (it never shows in Sent notices); it lands in the inbox and, where push is on, on the phone.
 */
export async function notifyHomeworkReminder(tx: DB, actor: Actor, e: { homeworkId: string; branchId: string; batchId: string; dueOn: string; title: string; body: string }) {
  const eventId = await insertEvent(tx, actor, { kind: "homework_reminder", branchId: e.branchId, batchId: e.batchId, startsOn: e.dueOn, title: e.title, body: e.body });
  await fanOutFamilies(
    tx,
    eventId,
    sql`exists (select 1 from enrolments en where en.student_id = s.id and en.batch_id = ${e.batchId}::uuid and en.status = 'active') and not exists (select 1 from homework_done d where d.homework_id = ${e.homeworkId}::uuid and d.student_id = s.id)`,
  );
  await enqueuePush(tx, [eventId]);
  return eventId;
}

// ---------------------------------------------------------------------------------------------
// The recipient's side: unread count, inbox, mark read
// ---------------------------------------------------------------------------------------------
// A previously delivered row is visible only while this login represents that child.
const currentFamily = sql`(r.role <> 'parent' or exists (select from parent_links pl
  where pl.parent_user_id = r.user_id and pl.student_id = r.student_id and pl.branch_id = r.branch_id))`;

export type BellItem = { id: string; title: string; body: string; kind: Kind; read: boolean; important: boolean; at: string };
export type BellFeed = { userId: string; items: BellItem[]; unread: number; notice: BellItem | null; more: number };

/** One indexed inbox page and one scan of this login's unread rows, even when a notice is older than the last five items. */
export function bellFeedSql(userId: string) {
  const visible = sql`r.user_id = ${userId}::uuid and ${currentFamily}
    and a.deleted_at is null and (a.expires_at is null or a.expires_at > now())`;
  const source = sql`from notification_recipients r join notification_events e on e.id = r.event_id
    left join announcements a on a.id = e.announcement_id`;
  const item = sql`r.id, e.title, e.body, e.kind, r.read_at is not null as read, coalesce(a.pinned, false) as important, r.created_at as at`;
  return sql`
    with recent as (
      select ${item} ${source} where ${visible} order by r.created_at desc, r.id desc limit 5
    ), pending as (
      select r.id, r.created_at, e.id as event_id, e.kind = 'announcement' and r.dismissed_at is null as show
      ${source} where ${visible} and r.read_at is null
    ), banner as (
      select ${item} ${source} where r.id = (select id from pending where show order by created_at desc, id desc limit 1)
    )
    select coalesce((select json_agg(recent order by recent.at desc, recent.id desc) from recent), '[]') as items,
      (select row_to_json(banner) from banner) as notice,
      least(count(*), 100)::int as unread,
      greatest(count(distinct event_id) filter (where show) - 1, 0)::int as more from pending`;
}

export async function bellFeed(db: DB, userId: string): Promise<BellFeed> {
  const result = await db.execute(bellFeedSql(userId));
  return { userId, ...rowsOf<Omit<BellFeed, "userId">>(result)[0] };
}

/** Dismissal only affects the banner. Important notices require an individual open. */
export async function dismissAnnouncement(db: DB, userId: string, id: string) {
  if (!isUuid(id)) return;
  await db.execute(sql`
    update notification_recipients r set dismissed_at = now()
    from notification_events e left join announcements a on a.id = e.announcement_id
    where r.event_id = e.id and e.kind = 'announcement' and not coalesce(a.pinned, false)
      and r.user_id = ${userId}::uuid and ${currentFamily} and r.read_at is null
      and e.id = (select r.event_id from notification_recipients r where r.id = ${id}::uuid and r.user_id = ${userId}::uuid and ${currentFamily})`);
}

/** Unread items for one login (for a parent, optionally one child). Capped at 100 so the badge never counts a long backlog. */
export async function unreadCount(db: DB, userId: string, studentId?: string | null): Promise<number> {
  const rows = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from (select 1 from notification_recipients r where r.user_id = ${userId}::uuid and ${currentFamily} and r.read_at is null ${studentId ? sql`and r.student_id = ${studentId}::uuid` : sql``} and not exists (select 1 from notification_events ev join announcements an on an.id = ev.announcement_id where ev.id = r.event_id and (an.deleted_at is not null or an.expires_at <= now())) limit 100) x`,
  );
  return Number(firstRow<{ n: number }>(rows)?.n ?? 0);
}

/** postgres.js returns the rows as the result, PGlite as { rows }: both are read through this. */
export function rowsOf<T>(res: unknown): T[] {
  return (Array.isArray(res) ? res : ((res as { rows?: T[] }).rows ?? [])) as T[];
}
const firstRow = <T>(res: unknown) => rowsOf<T>(res)[0];

export type InboxRow = {
  liveClassId: string | null;
  id: string;
  important: boolean;
  kind: Kind;
  title: string;
  body: string;
  startsOn: string | null;
  createdAt: Date;
  read: boolean;
  /** The child this is about, for a parent (and the student's own name for a student). Empty for a teacher. */
  studentName: string;
};

/** One login's inbox, newest first, keyset-paged on (created_at, id). Only this login's rows ever match. */
export async function listInbox(db: DB, userId: string, opts: { cursor?: string | null; size?: number } = {}): Promise<Page<InboxRow>> {
  const size = pageSize(opts.size ?? 20);
  const cur = decodeCursor(opts.cursor, 2);
  const r = notificationRecipients;
  const rows = await db
    .select({
      id: r.id,
      kind: notificationEvents.kind,
      liveClassId: notificationEvents.liveClassId,
      important: sql<boolean>`exists (select from announcements a where a.id = ${notificationEvents.announcementId} and a.pinned)`,
      title: notificationEvents.title,
      body: notificationEvents.body,
      startsOn: notificationEvents.startsOn,
      createdAt: r.createdAt,
      createdText: sql<string>`${r.createdAt}::text`,
      readAt: r.readAt,
      studentName: sql<string>`coalesce(${students.name}, '')`,
    })
    .from(r)
    .innerJoin(notificationEvents, eq(notificationEvents.id, r.eventId))
    .leftJoin(students, eq(students.id, r.studentId))
    .where(
      and(
        eq(r.userId, userId),
        sql`(${r.role} <> 'parent' or exists (select from parent_links pl where pl.parent_user_id = ${r.userId}
          and pl.student_id = ${r.studentId} and pl.branch_id = ${r.branchId}))`,
        // An expired notice drops off the list (the read receipt row stays, so the staff counts do not change).
        sql`not exists (select 1 from announcements an where an.id = ${notificationEvents.announcementId} and (an.deleted_at is not null or an.expires_at <= now()))`,
        afterCursor([sql`${r.createdAt}`, sql`${r.id}`], cur, "desc", ["timestamptz", "uuid"]),
      ),
    )
    .orderBy(desc(r.createdAt), desc(r.id))
    .limit(size + 1);
  const page = finishPage(rows, size, (x) => [x.createdText, x.id]);
  return { ...page, rows: page.rows.map((x) => ({ id: x.id, liveClassId: x.liveClassId, important: x.important, kind: x.kind, title: x.title, body: x.body, startsOn: x.startsOn, createdAt: x.createdAt, read: !!x.readAt, studentName: x.studentName })) };
}

/**
 * Marks this login's own rows read: the given ids, or all of them. Another login's ids simply match nothing. Opening an item also records on the
 * family's student row that someone in the family has seen it, which is what takes the family off the staff "not yet informed" list.
 */
export async function markRead(db: DB, userId: string, ids: string[] | "all"): Promise<number> {
  const valid = ids === "all" ? null : ids.filter(isUuid).slice(0, 200);
  if (valid && !valid.length) return 0;
  const res = await db.execute<{ n: number }>(sql`
    with u as (
      update notification_recipients r set read_at = now()
      where user_id = ${userId}::uuid and ${currentFamily} and read_at is null
      ${valid ? sql`and (r.id in (${uuidList(valid)}) or r.event_id in (
        select r.event_id from notification_recipients r join notification_events e on e.id = r.event_id
        where r.user_id = ${userId}::uuid and r.id in (${uuidList(valid)}) and ${currentFamily} and e.kind = 'announcement'
      ))` : sql`and not exists (select from notification_events e join announcements a on a.id = e.announcement_id where e.id = r.event_id and a.pinned)`}
      returning event_id, student_id
    ), f as (
      update notification_recipients r set family_seen_at = now()
      from u where r.event_id = u.event_id and r.role = 'student' and r.student_id = u.student_id and r.family_seen_at is null
      returning 1
    )
    select count(*)::int as n from u`);
  return Number(firstRow<{ n: number }>(res)?.n ?? 0);
}

/** Which of these classes have a change this login has not opened yet (for the "New" badge on schedule items). */
export async function unreadOccurrenceIds(db: DB, userId: string, studentId: string | null, occurrenceIds: string[]): Promise<Set<string>> {
  if (!occurrenceIds.length) return new Set();
  const ids = uuidList(occurrenceIds);
  const res = await db.execute<{ id: string }>(sql`
    select e.occurrence_id as id from notification_recipients r join notification_events e on e.id = r.event_id
    where r.user_id = ${userId}::uuid and ${currentFamily} and r.read_at is null ${studentId ? sql`and r.student_id = ${studentId}::uuid` : sql``} and e.occurrence_id in (${ids})
    union
    select e.result_occurrence_id from notification_recipients r join notification_events e on e.id = r.event_id
    where r.user_id = ${userId}::uuid and ${currentFamily} and r.read_at is null ${studentId ? sql`and r.student_id = ${studentId}::uuid` : sql``} and e.result_occurrence_id in (${ids})
    union
    select o.id from timetable_occurrences o
    join timetable_exceptions x on x.id = o.exception_id
    join notification_events e on (e.closure_id = x.closure_id or e.bulk_id = x.bulk_id) and (e.batch_id is null or e.batch_id = o.batch_id)
    join notification_recipients r on r.event_id = e.id
    where o.id in (${ids}) and r.user_id = ${userId}::uuid and ${currentFamily} and r.read_at is null ${studentId ? sql`and r.student_id = ${studentId}::uuid` : sql``}`);
  return new Set(rowsOf<{ id: string }>(res).map((x) => x.id));
}

// ---------------------------------------------------------------------------------------------
// Staff: events and the WhatsApp "not yet informed" list
// ---------------------------------------------------------------------------------------------
const STAFF = ["super_admin", "branch_admin", "teacher"];

/** Staff see an event when it is in their branches (or is for every branch); a teacher only for batches they teach. */
function eventVisible(scope: Scope) {
  const e = notificationEvents;
  return and(
    // Requests (phase H) are not notices: their events are read in the approvers' and requesters' inboxes only.
    sql`${e.kind} not in ('request_new', 'request_decided', 'homework_reminder')`,
    // branchCond is undefined for a super admin, and or(a, undefined) would silently drop the branch-less side, hiding every branch notice from the owner.
    scope.all ? undefined : or(isNull(e.branchId), branchCond(scope, e.branchId)),
    scope.role === "teacher" ? sql`${e.batchId} in (select bt.batch_id from batch_teachers bt where bt.teacher_id = ${scope.userId})` : undefined,
  );
}

export type EventRow = {
  id: string;
  kind: Kind;
  title: string;
  body: string;
  startsOn: string | null;
  createdAt: Date;
  createdByName: string;
  /** Families in the caller's branches. */
  families: number;
  /** Nobody told yet: no WhatsApp sent and nobody opened it in the app. */
  pending: number;
  seen: number;
  sent: number;
};

type FamilyCounts = { families: number; pending: number; seen: number; sent: number };

/** Family counts per event (student rows only, in the caller's branches), from the per-event unique index. */
async function familyCounts(db: DB, scope: Scope, ids: string[]): Promise<Map<string, FamilyCounts>> {
  const counts = new Map<string, FamilyCounts>();
  if (!ids.length) return counts;
  const r = notificationRecipients;
  const c = await db
    .select({
      eventId: r.eventId,
      families: sql<number>`count(*)::int`,
      sent: sql<number>`(count(*) filter (where ${r.waSentAt} is not null))::int`,
      seen: sql<number>`(count(*) filter (where ${r.waSentAt} is null and ${r.familySeenAt} is not null))::int`,
      pending: sql<number>`(count(*) filter (where ${r.waSentAt} is null and ${r.familySeenAt} is null))::int`,
    })
    .from(r)
    .where(and(inArray(r.eventId, ids), eq(r.role, "student"), branchCond(scope, r.branchId)))
    .groupBy(r.eventId);
  for (const x of c) counts.set(x.eventId, x);
  return counts;
}

/** Counts for one event the caller may see (all zero otherwise). */
export async function eventCounts(db: DB, scope: Scope, eventId: string): Promise<FamilyCounts> {
  const e = await loadEvent(db, scope, eventId);
  return (e && (await familyCounts(db, scope, [e.id])).get(e.id)) || { families: 0, pending: 0, seen: 0, sent: 0 };
}

/** Recent events with how many families are still not informed (newest first, keyset-paged). */
export async function listEvents(db: DB, scope: Scope, opts: { cursor?: string | null; size?: number } = {}): Promise<Page<EventRow>> {
  if (!STAFF.includes(scope.role)) return { rows: [], next: null, size: 0 };
  const size = pageSize(opts.size ?? 20);
  const cur = decodeCursor(opts.cursor, 2);
  const e = notificationEvents;
  const rows = await db
    .select({ e, createdText: sql<string>`${e.createdAt}::text` })
    .from(e)
    .where(and(eventVisible(scope), afterCursor([sql`${e.createdAt}`, sql`${e.id}`], cur, "desc", ["timestamptz", "uuid"])))
    .orderBy(desc(e.createdAt), desc(e.id))
    .limit(size + 1);
  const page = finishPage(rows, size, (x) => [x.createdText, x.e.id]);
  const counts = await familyCounts(db, scope, page.rows.map((x) => x.e.id));
  return {
    ...page,
    rows: page.rows.map((x) => ({
      id: x.e.id,
      kind: x.e.kind,
      title: x.e.title,
      body: x.e.body,
      startsOn: x.e.startsOn,
      createdAt: x.e.createdAt,
      createdByName: x.e.createdByName,
      ...(counts.get(x.e.id) ?? { families: 0, pending: 0, seen: 0, sent: 0 }),
    })),
  };
}

async function loadEvent(db: DB, scope: Scope, eventId: string, currentOrigin?: string) {
  if (!isUuid(eventId) || !STAFF.includes(scope.role)) return null;
  const [e] = await db.select().from(notificationEvents).where(and(eq(notificationEvents.id, eventId), eventVisible(scope)));
  if (!e) return null;
  const [room] = e.liveClassId ? await db.select({ origin: liveClasses.origin, host: liveClasses.hostId, managed: liveClasses.managed,
    started: liveClasses.startedAt, ended: liveClasses.endedAt }).from(liveClasses).where(eq(liveClasses.id, e.liveClassId)) : [];
  const origin = process.env.LIVE_ORIGIN || currentOrigin || room?.origin;
  return { ...e, canStart: room?.managed && room.host === scope.userId && !room.started && !room.ended,
    url: room && origin ? new URL("/classes/" + e.liveClassId, origin).href : "" };
}

export type FamilyShow = "pending" | "seen" | "sent";
export type FamilyRow = { studentId: string; name: string; sendTo: "guardian" | "student" | null; phone: string; link: string | null; seen: boolean; sentAt: Date | null; sentByName: string; consent: boolean; delivery?: string };

/** The WhatsApp text for an event (short, one template; a person reads it before pressing send). */
export const waText = (e: { title: string; body: string; url?: string }) => `${e.title}\n${e.body}`.trim().slice(0, 900) + (e.url ? "\n" + e.url : "") + "\n- Gaurav Classes";

export async function recordLiveConsent(db: DB, scope: Scope, eventId: string, studentId: string, phone: string, agreed: boolean) {
  const event = await loadEvent(db, scope, eventId);
  if (!event?.liveClassId || !event.batchId || !isUuid(studentId)) throw new UserError("Live notice not found.");
  const r = notificationRecipients;
  const [row] = await db.select({ phone: students.phone, guardian: students.guardianPhone }).from(r)
    .innerJoin(students, eq(students.id, r.studentId)).where(and(eq(r.eventId, event.id), eq(r.studentId, studentId),
      eq(r.role, "student"), branchCond(scope, r.branchId), liveAudience(event.batchId)));
  if (!row || (normalizePhone(row.guardian) ?? normalizePhone(row.phone)) !== phone) throw new UserError("Refresh the family details first.");
  if (agreed) {
    const values = { phone, recordedBy: scope.userId, createdAt: new Date() };
    await db.insert(liveWaConsent).values({ studentId, ...values }).onConflictDoUpdate({ target: liveWaConsent.studentId, set: values });
  } else await db.delete(liveWaConsent).where(eq(liveWaConsent.studentId, studentId));
}

/**
 * Families of one event for the staff list, by name: `pending` = not told yet, `seen` = opened in the app but no WhatsApp, `sent` = a staff member
 * tapped the WhatsApp link. Keyset-paged. The wa.me link goes to the guardian's number, else the student's own.
 */
export async function listFamilies(db: DB, scope: Scope, eventId: string, opts: { show?: FamilyShow; cursor?: string | null; size?: number; origin?: string } = {}) {
  const event = await loadEvent(db, scope, eventId, opts.origin);
  if (!event) throw new UserError("Notification not found.");
  const show = opts.show ?? "pending";
  const size = pageSize(opts.size ?? 30);
  const cur = decodeCursor(opts.cursor, 2);
  const r = notificationRecipients;
  const cond = show === "sent" ? sql`${r.waSentAt} is not null` : show === "seen" ? sql`${r.waSentAt} is null and ${r.familySeenAt} is not null` : sql`${r.waSentAt} is null and ${r.familySeenAt} is null`;
  const rows = await db
    .select({ studentId: r.studentId, name: students.name, phone: students.phone, guardianPhone: students.guardianPhone, seen: sql<boolean>`${r.familySeenAt} is not null`, sentAt: r.waSentAt, sentByName: r.waSentByName })
    .from(r)
    .innerJoin(students, eq(students.id, r.studentId))
    .where(and(eq(r.eventId, event.id), eq(r.role, "student"), branchCond(scope, r.branchId), event.liveClassId && event.batchId ? liveAudience(event.batchId) : undefined, cond, afterCursor([sql`${students.name}`, sql`${r.studentId}`], cur, "asc", ["text", "uuid"])))
    .orderBy(students.name, r.studentId)
    .limit(size + 1);
  const page = finishPage(rows, size, (x) => [x.name, x.studentId!]);
  const text = waText(event);
  const consents = event.liveClassId && page.rows.length ? await db.select().from(liveWaConsent)
    .where(inArray(liveWaConsent.studentId, page.rows.map(x => x.studentId!))) : [];
  const deliveries = event.liveClassId ? await db.select().from(liveWa).where(eq(liveWa.eventId, event.id)) : [];
  const families = page.rows.map((x): FamilyRow => {
    const g = normalizePhone(x.guardianPhone);
    const s = normalizePhone(x.phone);
    const phone = g ?? s ?? "";
    const consent = consents.some(c => c.studentId === x.studentId && c.phone === phone);
    const delivery = deliveries.find(d => d.phone === phone)?.status;
    const reserved = delivery && !["failed", "skipped"].includes(delivery);
    return { studentId: x.studentId!, name: x.name, sendTo: g ? "guardian" : s ? "student" : null, phone, consent, delivery,
      link: reserved ? null : waLink(phone, text), seen: x.seen, sentAt: x.sentAt, sentByName: x.sentByName };
  });
  return { event, rows: families, next: page.next, size };
}

/**
 * A person tapped "WhatsApp" for one family. Records who and when, so the family leaves the not-yet-informed list and cannot be messaged twice for
 * this event; returns the wa.me link to open. Brothers and sisters on the same event with the same guardian number are marked too (one message
 * covers them). A second tap for the same family is refused, which is the double-send guard.
 */
export async function markWhatsappSent(db: DB, scope: Scope, eventId: string, studentId: string, ip = "", origin?: string): Promise<{ link: string; marked: number }> {
  if (!isUuid(studentId)) throw new UserError("Family not found.");
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    const event = await loadEvent(tx, scope, eventId, origin);
    if (!event) throw new UserError("Notification not found.");
    const r = notificationRecipients;
    const [row] = await tx
      .select({ id: r.id, branchId: r.branchId, waSentAt: r.waSentAt, waSentByName: r.waSentByName, phone: students.phone, guardianPhone: students.guardianPhone })
      .from(r)
      .innerJoin(students, eq(students.id, r.studentId))
      .where(and(eq(r.eventId, event.id), eq(r.role, "student"), eq(r.studentId, studentId), branchCond(scope, r.branchId), event.liveClassId && event.batchId ? liveAudience(event.batchId) : undefined));
    if (!row) throw new UserError("Family not found.");
    const link = waLink(row.guardianPhone, waText(event)) ?? waLink(row.phone, waText(event));
    if (!link) throw new UserError("This family has no valid mobile number.");
    if (row.waSentAt) throw new UserError(`Already messaged by ${row.waSentByName || "staff"}. Not sending twice.`);
    if (event.liveClassId) {
      const phone = normalizePhone(row.guardianPhone) ?? normalizePhone(row.phone)!;
      const [auto] = await tx.select().from(liveWa).where(and(eq(liveWa.eventId, event.id), eq(liveWa.phone, phone)));
      if (auto && !["failed", "skipped"].includes(auto.status)) throw new UserError("Already queued or sent. Check the WhatsApp status.");
    }
    // Compare-and-set, so two people tapping together cannot both win.
    const won = await tx
      .update(r)
      .set({ waSentAt: new Date(), waSentBy: scope.userId, waSentByName: scope.userName })
      .where(and(eq(r.id, row.id), isNull(r.waSentAt)))
      .returning({ id: r.id });
    if (!won.length) throw new UserError("Already messaged by someone else. Not sending twice.");
    let marked = 1;
    if (normalizePhone(row.guardianPhone)) {
      const sibs = await tx
        .update(r)
        .set({ waSentAt: new Date(), waSentBy: scope.userId, waSentByName: scope.userName })
        .where(
          and(
            eq(r.eventId, event.id),
            eq(r.role, "student"),
            isNull(r.waSentAt),
            branchCond(scope, r.branchId),
            sql`${r.studentId} in (select s2.id from students s2 where s2.guardian_phone = ${row.guardianPhone})`,
          ),
        )
        .returning({ id: r.id });
      marked += sibs.length;
    }
    await audit(tx, { userId: scope.userId, userName: scope.userName, branchId: row.branchId, action: "notification.whatsapp", entity: "notification_event", entityId: event.id, details: { studentId, families: marked }, ip });
    return { link, marked };
  });
}

/** The wa.me link for a family that has already been marked sent (so reading it again never sends or records anything). Null otherwise. */
export async function sentWhatsappLink(db: DB, scope: Scope, eventId: string, studentId: string, origin?: string): Promise<{ name: string; link: string; sentByName: string } | null> {
  const event = await loadEvent(db, scope, eventId, origin);
  if (!event || !isUuid(studentId)) return null;
  const r = notificationRecipients;
  const [row] = await db
    .select({ name: students.name, phone: students.phone, guardianPhone: students.guardianPhone, sentByName: r.waSentByName })
    .from(r)
    .innerJoin(students, eq(students.id, r.studentId))
    .where(and(eq(r.eventId, event.id), eq(r.role, "student"), eq(r.studentId, studentId), branchCond(scope, r.branchId), sql`${r.waSentAt} is not null`,
      event.liveClassId && event.batchId ? liveAudience(event.batchId) : undefined));
  const link = row && (waLink(row.guardianPhone, waText(event)) ?? waLink(row.phone, waText(event)));
  return row && link ? { name: row.name, link, sentByName: row.sentByName } : null;
}

/** Name of a batch for message text. */
export async function batchLabel(db: DB, batchId: string): Promise<string> {
  const [b] = await db.select({ name: batches.name }).from(batches).where(eq(batches.id, batchId));
  return b?.name ?? "";
}
