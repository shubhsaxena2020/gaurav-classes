import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { announcements, batches, branches, enrolments, students } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { waLink } from "@/lib/whatsapp";
import { notifyAnnouncement } from "./notifications";
import { isUuid, workableBatch, workableBatches, type BatchLite, type StudentContext } from "./access";
import { assertBranch, branchCond, type Scope } from "./scope";

export type AnnouncementTarget = "all" | "branch" | "batch";
export type AnnouncementInput = { target: AnnouncementTarget; branchId?: string; batchId?: string; title: string; body: string; pinned?: boolean };

const targetOf = (a: { branchId: string | null; batchId: string | null }): AnnouncementTarget => (a.batchId ? "batch" : a.branchId ? "branch" : "all");

export async function createAnnouncement(db: DB, scope: Scope, input: AnnouncementInput, ip = "") {
  const title = input.title.trim();
  const body = input.body.trim();
  if (title.length < 2) throw new UserError("Enter a title.");
  if (body.length < 2) throw new UserError("Write the announcement.");
  if (title.length > 120 || body.length > 2000) throw new UserError("That announcement is too long.");
  let branchId: string | null = null;
  let batchId: string | null = null;
  if (input.target === "all") {
    if (scope.role !== "super_admin") throw new AuthzError("Only the owner can post to every branch.");
  } else if (input.target === "branch") {
    if (scope.role === "teacher") throw new AuthzError("Teachers post to their batches.");
    if (!input.branchId || !isUuid(input.branchId)) throw new UserError("Pick a branch.");
    assertBranch(scope, input.branchId);
    branchId = input.branchId;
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
      .values({ branchId, batchId, title, body, pinned: !!input.pinned && scope.role !== "teacher", createdBy: scope.userId, createdByName: scope.userName })
      .returning();
    await audit(tx, { userId: scope.userId, userName: scope.userName, branchId, action: "announcement.create", entity: "announcement", entityId: row.id, details: { target: input.target, batchId }, ip });
    await notifyAnnouncement(tx, scope, row);
    return row;
  });
}

export type AnnouncementRow = {
  id: string;
  target: AnnouncementTarget;
  branchId: string | null;
  branchName: string;
  batchId: string | null;
  batchName: string;
  title: string;
  body: string;
  pinned: boolean;
  createdByName: string;
  createdAt: Date;
};

const rowSelect = {
  a: announcements,
  branchName: sql<string>`coalesce(${branches.name}, '')`,
  batchName: sql<string>`coalesce(${batches.name}, '')`,
};
const mapRow = (r: { a: typeof announcements.$inferSelect; branchName: string; batchName: string }): AnnouncementRow => ({
  id: r.a.id,
  target: targetOf(r.a),
  branchId: r.a.branchId,
  branchName: r.branchName,
  batchId: r.a.batchId,
  batchName: r.batchName,
  title: r.a.title,
  body: r.a.body,
  pinned: r.a.pinned,
  createdByName: r.a.createdByName,
  createdAt: r.a.createdAt,
});

/**
 * Announcements staff can see: every "all" notice, their branches' notices, and batch notices of batches they work with
 * (a teacher does not see the other batches' notices).
 */
export async function listStaffAnnouncements(db: DB, scope: Scope, limit = 50): Promise<AnnouncementRow[]> {
  const mine = scope.role === "teacher" ? (await workableBatches(db, scope)).map((b) => b.id) : null;
  const rows = await db
    .select(rowSelect)
    .from(announcements)
    .leftJoin(branches, eq(branches.id, announcements.branchId))
    .leftJoin(batches, eq(batches.id, announcements.batchId))
    .where(
      and(
        isNull(announcements.deletedAt),
        scope.all ? undefined : or(isNull(announcements.branchId), branchCond(scope, announcements.branchId)),
        mine ? or(isNull(announcements.batchId), mine.length ? inArray(announcements.batchId, mine) : sql`false`) : undefined,
      ),
    )
    .orderBy(desc(announcements.pinned), desc(announcements.createdAt))
    .limit(limit);
  return rows.map(mapRow);
}

export async function removeAnnouncement(db: DB, scope: Scope, id: string, ip = "") {
  if (!isUuid(id)) throw new UserError("Announcement not found.");
  const [a] = await db.select().from(announcements).where(and(eq(announcements.id, id), isNull(announcements.deletedAt)));
  if (!a) throw new UserError("Announcement not found.");
  const outside = targetOf(a) === "all" ? scope.role !== "super_admin" : !!a.branchId && !scope.all && !scope.branchIds.includes(a.branchId);
  if (outside) throw new AuthzError();
  if (scope.role === "teacher" && a.createdBy !== scope.userId) throw new AuthzError("You can remove only your own announcements.");
  await db.update(announcements).set({ deletedAt: new Date() }).where(eq(announcements.id, id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: a.branchId, action: "announcement.remove", entity: "announcement", entityId: id, ip });
}

/**
 * What one student (or their parent) sees: notices for all branches, for their branch, and for the batches they are
 * actively enrolled in. A notice for another batch or branch never matches.
 */
export async function announcementsFor(db: DB, ctx: StudentContext, limit = 5): Promise<AnnouncementRow[]> {
  const rows = await db
    .select(rowSelect)
    .from(announcements)
    .leftJoin(branches, eq(branches.id, announcements.branchId))
    .leftJoin(batches, eq(batches.id, announcements.batchId))
    .where(
      and(
        isNull(announcements.deletedAt),
        or(
          and(isNull(announcements.branchId), isNull(announcements.batchId)),
          and(eq(announcements.branchId, ctx.branchId), isNull(announcements.batchId)),
          ctx.batchIds.length ? inArray(announcements.batchId, ctx.batchIds) : sql`false`,
        ),
      ),
    )
    .orderBy(desc(announcements.pinned), desc(announcements.createdAt))
    .limit(limit);
  return rows.map(mapRow);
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
