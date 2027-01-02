import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, batchTeachers, studentNotes, students } from "@/db/schema";
import { audit } from "@/lib/audit";
import { NOTE_EXT, NOTE_MIME, sniffNoteFile, type NoteFileType } from "@/lib/file-sniff";
import { UserError } from "@/lib/errors";
import { isUuid, studentContext, workableBatch, workableBatches, type StudentContext } from "./access";
import { branchCond, type Scope } from "./scope";
import { newFileKey, storeFor, uploadStore, type Disposition } from "./storage";

/** Below the 4 MB request limit of the host, so a note never fails half way. SPEC says 10 MB; see README (known limits). */
export const MAX_NOTE_BYTES = 3 * 1024 * 1024;
export const MAX_NOTES_PER_STUDENT = 30;

export type NoteErrorCode = "type" | "name" | "size" | "empty" | "batch" | "title" | "limit";
/** A refused upload. The code lets the phone screens show the reason in the student's language. */
export class NoteUploadError extends UserError {
  constructor(public readonly code: NoteErrorCode, message: string) {
    super(message);
  }
}

export type NoteStatus = "private" | "pending" | "shared" | "rejected";

/**
 * Student upload. The kind of file comes from its bytes (PDF, PNG or JPEG); a renamed .exe, a script or anything else is
 * refused whatever it is called, and a name whose extension disagrees with the bytes is refused too.
 */
export async function uploadNote(db: DB, ctx: StudentContext, input: { batchId: string; title: string; file: { bytes: Buffer; name: string }; share: boolean }, ip = "") {
  if (!isUuid(input.batchId) || !ctx.batchIds.includes(input.batchId)) throw new NoteUploadError("batch", "Pick one of your batches.");
  const title = input.title.trim();
  if (title.length < 2) throw new NoteUploadError("title", "Enter a title for the note.");
  const { bytes, name } = input.file;
  if (!bytes.length) throw new NoteUploadError("empty", "Choose a file.");
  if (bytes.length > MAX_NOTE_BYTES) throw new NoteUploadError("size", `The file is larger than ${MAX_NOTE_BYTES / 1024 / 1024} MB.`);
  const kind = sniffNoteFile(bytes);
  if (!kind) throw new NoteUploadError("type", "Only PDF, PNG or JPEG files are accepted.");
  const ext = /\.([A-Za-z0-9]{1,5})$/.exec(name.trim())?.[1]?.toLowerCase();
  if (!ext || !NOTE_EXT[kind].includes(ext)) throw new NoteUploadError("name", "The file name does not match what the file really is.");
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(studentNotes).where(and(eq(studentNotes.studentId, ctx.studentId), isNull(studentNotes.deletedAt)));
  if (n >= MAX_NOTES_PER_STUDENT) throw new NoteUploadError("limit", "You have reached the limit of saved notes. Delete an old one first.");
  const store = uploadStore();
  const key = newFileKey(input.batchId, kind).replace(/^batch\//, "notes/");
  await store.put(key, bytes, NOTE_MIME[kind]);
  const [row] = await db
    .insert(studentNotes)
    .values({ branchId: ctx.branchId, batchId: input.batchId, studentId: ctx.studentId, title: title.slice(0, 120), fileType: kind, storageKind: store.kind, storageRef: key, sizeBytes: bytes.length, status: input.share ? "pending" : "private" })
    .returning();
  await audit(db, { userId: null, userName: "student", branchId: ctx.branchId, action: "note.upload", entity: "student_note", entityId: row.id, details: { batchId: input.batchId, type: kind, share: input.share }, ip });
  return row;
}

export type MyNote = { id: string; title: string; batchName: string; fileType: NoteFileType; sizeBytes: number; status: NoteStatus; createdAt: Date };

export async function myNotes(db: DB, ctx: StudentContext): Promise<MyNote[]> {
  const rows = await db
    .select({ n: studentNotes, batchName: batches.name })
    .from(studentNotes)
    .innerJoin(batches, eq(batches.id, studentNotes.batchId))
    .where(and(eq(studentNotes.studentId, ctx.studentId), isNull(studentNotes.deletedAt)))
    .orderBy(desc(studentNotes.createdAt));
  return rows.map((r) => ({ id: r.n.id, title: r.n.title, batchName: r.batchName, fileType: r.n.fileType as NoteFileType, sizeBytes: r.n.sizeBytes, status: r.n.status, createdAt: r.n.createdAt }));
}

export type SharedNote = { id: string; title: string; batchName: string; fileType: NoteFileType; by: string; createdAt: Date };

/** Classmates' notes the teacher approved for the batch. Only approved ones, and never the student's own private notes. */
export async function sharedNotes(db: DB, ctx: StudentContext): Promise<SharedNote[]> {
  if (!ctx.batchIds.length) return [];
  const rows = await db
    .select({ n: studentNotes, batchName: batches.name, by: students.name })
    .from(studentNotes)
    .innerJoin(batches, eq(batches.id, studentNotes.batchId))
    .innerJoin(students, eq(students.id, studentNotes.studentId))
    .where(and(inArray(studentNotes.batchId, ctx.batchIds), eq(studentNotes.status, "shared"), ne(studentNotes.studentId, ctx.studentId), isNull(studentNotes.deletedAt)))
    .orderBy(desc(studentNotes.createdAt));
  // Credit shows the first name only.
  return rows.map((r) => ({ id: r.n.id, title: r.n.title, batchName: r.batchName, fileType: r.n.fileType as NoteFileType, by: r.by.split(/\s+/)[0], createdAt: r.n.createdAt }));
}

async function ownNote(db: DB, ctx: StudentContext, id: string) {
  if (!isUuid(id)) throw new UserError("Note not found.");
  const [n] = await db.select().from(studentNotes).where(and(eq(studentNotes.id, id), eq(studentNotes.studentId, ctx.studentId), isNull(studentNotes.deletedAt)));
  if (!n) throw new UserError("Note not found.");
  return n;
}

/** The student asks for the note to be shared with the batch: it waits for a teacher. */
export async function requestShare(db: DB, ctx: StudentContext, id: string, ip = "") {
  const n = await ownNote(db, ctx, id);
  if (n.status !== "private" && n.status !== "rejected") throw new UserError("This note is already waiting or shared.");
  await db.update(studentNotes).set({ status: "pending", reviewedBy: null, reviewedAt: null }).where(eq(studentNotes.id, n.id));
  await audit(db, { branchId: n.branchId, userName: "student", action: "note.request_share", entity: "student_note", entityId: n.id, ip });
}

/** Back to private: withdraws a request or stops sharing. */
export async function makePrivate(db: DB, ctx: StudentContext, id: string, ip = "") {
  const n = await ownNote(db, ctx, id);
  await db.update(studentNotes).set({ status: "private" }).where(eq(studentNotes.id, n.id));
  await audit(db, { branchId: n.branchId, userName: "student", action: "note.make_private", entity: "student_note", entityId: n.id, ip });
}

export async function removeMyNote(db: DB, ctx: StudentContext, id: string, ip = "") {
  const n = await ownNote(db, ctx, id);
  await db.update(studentNotes).set({ deletedAt: new Date() }).where(eq(studentNotes.id, n.id));
  await audit(db, { branchId: n.branchId, userName: "student", action: "note.remove", entity: "student_note", entityId: n.id, ip });
}

// ---------------------------------------------------------------------------------------------
// Staff moderation. Staff only ever see notes someone asked to share (pending, shared) or that they turned down; a
// student's private notes are not in any staff query.
// ---------------------------------------------------------------------------------------------
export type ReviewRow = { id: string; title: string; batchId: string; batchName: string; branchId: string; studentName: string; fileType: NoteFileType; sizeBytes: number; status: NoteStatus; createdAt: Date };

export async function reviewQueue(db: DB, scope: Scope): Promise<ReviewRow[]> {
  const mine = (await workableBatches(db, scope)).map((b) => b.id);
  if (!mine.length) return [];
  const rows = await db
    .select({ n: studentNotes, batchName: batches.name, studentName: students.name })
    .from(studentNotes)
    .innerJoin(batches, eq(batches.id, studentNotes.batchId))
    .innerJoin(students, eq(students.id, studentNotes.studentId))
    .where(and(inArray(studentNotes.batchId, mine), inArray(studentNotes.status, ["pending", "shared"]), isNull(studentNotes.deletedAt)))
    .orderBy(asc(sql`case ${studentNotes.status} when 'pending' then 0 else 1 end`), desc(studentNotes.createdAt));
  return rows.map((r) => ({ id: r.n.id, title: r.n.title, batchId: r.n.batchId, batchName: r.batchName, branchId: r.n.branchId, studentName: r.studentName, fileType: r.n.fileType as NoteFileType, sizeBytes: r.n.sizeBytes, status: r.n.status, createdAt: r.n.createdAt }));
}

export function pendingNotes(db: DB, scope: Scope) {
  return db.select({ n: sql<number>`count(*)::int` }).from(studentNotes)
    .innerJoin(batches, eq(batches.id, studentNotes.batchId))
    .where(and(
      eq(studentNotes.status, "pending"), isNull(studentNotes.deletedAt), isNull(batches.deletedAt),
      branchCond(scope, batches.branchId), eq(batches.branchId, studentNotes.branchId),
      scope.role === "teacher" ? sql`exists (select from ${batchTeachers} bt where bt.batch_id = ${batches.id} and bt.teacher_id = ${scope.userId})`
        : scope.role === "branch_admin" || scope.role === "super_admin" ? undefined : sql`false`,
    ));
}

export async function pendingNoteCount(db: DB, scope: Scope): Promise<number> {
  const [r] = await pendingNotes(db, scope);
  return r.n;
}

/** approve: pending -> shared with the batch. reject: pending or shared -> rejected (back to the owner only). */
export async function moderateNote(db: DB, scope: Scope, id: string, decision: "approve" | "reject", ip = "") {
  if (!isUuid(id)) throw new UserError("Note not found.");
  const [n] = await db.select().from(studentNotes).where(and(eq(studentNotes.id, id), isNull(studentNotes.deletedAt)));
  // A private note is invisible to staff, exactly like a note of another batch.
  if (!n || n.status === "private" || !(await workableBatch(db, scope, n.batchId))) throw new UserError("Note not found.");
  if (decision === "approve" && n.status !== "pending") throw new UserError("Only notes waiting for review can be approved.");
  await db.update(studentNotes).set({ status: decision === "approve" ? "shared" : "rejected", reviewedBy: scope.userId, reviewedAt: new Date() }).where(eq(studentNotes.id, n.id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: n.branchId, action: `note.${decision}`, entity: "student_note", entityId: n.id, details: { batchId: n.batchId }, ip });
}

// ---------------------------------------------------------------------------------------------
// Opening a file
// ---------------------------------------------------------------------------------------------
/**
 * Signed 10 minute link to a note, or null (a plain 404). The owner can always open their own. Another student only when
 * the note is shared in a batch they are enrolled in. Staff only when it is pending or shared in a batch they work with.
 */
export async function noteFileLink(db: DB, viewer: { id: string; role: string }, scope: Scope, noteId: string, now = Date.now()) {
  if (!isUuid(noteId)) return null;
  const [n] = await db.select().from(studentNotes).where(and(eq(studentNotes.id, noteId), isNull(studentNotes.deletedAt)));
  if (!n) return null;
  let allowed = false;
  if (viewer.role === "student") {
    const ctx = await studentContext(db, viewer.id);
    allowed = !!ctx && (n.studentId === ctx.studentId || (n.status === "shared" && ctx.batchIds.includes(n.batchId)));
  } else if (viewer.role === "super_admin" || viewer.role === "branch_admin" || viewer.role === "teacher") {
    allowed = (n.status === "pending" || n.status === "shared") && !!(await workableBatch(db, scope, n.batchId));
  }
  if (!allowed) return null;
  const disposition: Disposition = "inline";
  return { url: await storeFor(n.storageKind).signedGetUrl(n.storageRef, { userId: viewer.id, disposition, filename: `${n.title}.${n.fileType}`, now }), contentType: NOTE_MIME[n.fileType as NoteFileType] };
}
