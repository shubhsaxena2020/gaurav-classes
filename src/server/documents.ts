import { and, desc, eq, ilike, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { studentDocuments, students } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { NOTE_EXT, NOTE_MIME, sniffNoteFile } from "@/lib/file-sniff";
import { isUuid, parentChildren, studentContext, type StudentContext } from "./access";
import { afterCursor, decodeCursor, finishPage, likePattern, searchText, type Page } from "./paging";
import { branchCond, type Scope } from "./scope";
import { newFileKey, storeFor, uploadStore, type Disposition } from "./storage";

/** Same ceiling as notes: below the 4 MB request limit of the host. */
export const MAX_DOCUMENT_BYTES = 3 * 1024 * 1024;
export const MAX_DOCUMENTS_PER_STUDENT = 20;
export const DOCUMENT_CATEGORIES = { id_proof: "ID proof", address_proof: "Address proof", marksheet: "Marksheet", photo: "Photograph", other: "Other" } as const;
export type DocumentCategory = keyof typeof DOCUMENT_CATEGORIES;
export const isDocumentCategory = (s: unknown): s is DocumentCategory => typeof s === "string" && s in DOCUMENT_CATEGORIES;
export type DocumentStatus = "pending" | "verified" | "rejected";

export type DocumentRow = { id: string; studentId: string; studentName: string; category: DocumentCategory; filename: string; sizeBytes: number; status: DocumentStatus; createdAt: Date };

/**
 * A student or their parent uploads a document for that student. The kind of file comes from its bytes (PDF, PNG or JPEG), a name that disagrees with the
 * bytes is refused, and the file goes to the same store as notes (R2, or the demo store). Only metadata is kept in the database.
 */
export async function uploadDocument(db: DB, ctx: StudentContext, user: { id: string; name: string }, input: { category: string; file: { bytes: Buffer; name: string } }, ip = "") {
  if (!isDocumentCategory(input.category)) throw new UserError("Pick what kind of document it is.");
  const { bytes, name } = input.file;
  if (!bytes.length) throw new UserError("Choose a file.");
  if (bytes.length > MAX_DOCUMENT_BYTES) throw new UserError(`The file is larger than ${MAX_DOCUMENT_BYTES / 1024 / 1024} MB.`);
  const kind = sniffNoteFile(bytes);
  if (!kind) throw new UserError("Only PDF, PNG or JPEG files are accepted.");
  const ext = /\.([A-Za-z0-9]{1,5})$/.exec(name.trim())?.[1]?.toLowerCase();
  if (!ext || !NOTE_EXT[kind].includes(ext)) throw new UserError("The file name does not match what the file really is.");
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(studentDocuments).where(and(eq(studentDocuments.studentId, ctx.studentId), isNull(studentDocuments.deletedAt)));
  if (n >= MAX_DOCUMENTS_PER_STUDENT) throw new UserError("The document locker is full. Remove an old document first.");
  const store = uploadStore();
  const key = newFileKey(ctx.studentId, kind).replace(/^batch\//, "docs/");
  await store.put(key, bytes, NOTE_MIME[kind]);
  const [row] = await db
    .insert(studentDocuments)
    .values({ branchId: ctx.branchId, studentId: ctx.studentId, category: input.category, filename: name.trim().slice(0, 120), contentType: NOTE_MIME[kind], sizeBytes: bytes.length, storageKind: store.kind, storageKey: key, uploadedBy: user.id })
    .returning();
  await audit(db, { userId: user.id, userName: user.name, branchId: ctx.branchId, action: "document.upload", entity: "student_document", entityId: row.id, details: { category: input.category, type: kind, size: bytes.length }, ip });
  return row;
}

const toRow = (r: { d: typeof studentDocuments.$inferSelect; studentName: string }): DocumentRow => ({ id: r.d.id, studentId: r.d.studentId, studentName: r.studentName, category: r.d.category as DocumentCategory, filename: r.d.filename, sizeBytes: r.d.sizeBytes, status: r.d.status, createdAt: r.d.createdAt });

/** The locker of one student (the ctx comes from viewerContext). */
export async function familyDocuments(db: DB, ctx: StudentContext): Promise<DocumentRow[]> {
  const rows = await db.select({ d: studentDocuments, studentName: students.name }).from(studentDocuments).innerJoin(students, eq(students.id, studentDocuments.studentId)).where(and(eq(studentDocuments.studentId, ctx.studentId), isNull(studentDocuments.deletedAt))).orderBy(desc(studentDocuments.createdAt)).limit(MAX_DOCUMENTS_PER_STUDENT);
  return rows.map(toRow);
}

/** A family login removes a document that is not verified yet (a verified one stays: ask the office). */
export async function removeFamilyDocument(db: DB, ctx: StudentContext, user: { id: string; name: string }, id: string, ip = "") {
  if (!isUuid(id)) throw new UserError("Document not found.");
  const [d] = await db.select().from(studentDocuments).where(and(eq(studentDocuments.id, id), eq(studentDocuments.studentId, ctx.studentId), isNull(studentDocuments.deletedAt)));
  if (!d) throw new UserError("Document not found.");
  if (d.status === "verified") throw new UserError("A verified document stays on file. Ask the office to remove it.");
  await db.update(studentDocuments).set({ deletedAt: new Date() }).where(eq(studentDocuments.id, id));
  await audit(db, { userId: user.id, userName: user.name, branchId: d.branchId, action: "document.remove", entity: "student_document", entityId: id, ip });
}

const isAdmin = (s: Scope) => s.role === "super_admin" || s.role === "branch_admin";

/** Admins: documents of their branches, pending first, with a student-name search. Keyset-paged. */
export async function staffDocuments(db: DB, scope: Scope, opts: { status?: DocumentStatus; q?: string; cursor?: string | null; size?: number } = {}): Promise<Page<DocumentRow>> {
  const size = Math.max(1, Math.min(50, opts.size ?? 25));
  if (!isAdmin(scope)) return { rows: [], next: null, size };
  const { q } = searchText(opts.q);
  const d = studentDocuments;
  const pend = sql<number>`(case when ${d.status} = 'pending' then 1 else 0 end)`;
  const rows = await db
    .select({ d, studentName: students.name })
    .from(d)
    .innerJoin(students, eq(students.id, d.studentId))
    .where(and(isNull(d.deletedAt), branchCond(scope, d.branchId), opts.status ? eq(d.status, opts.status) : undefined, q ? ilike(students.name, likePattern(q)) : undefined, afterCursor([pend, sql`${d.createdAt}`, sql`${d.id}`], decodeCursor(opts.cursor, 3), "desc", ["int", "timestamptz", "uuid"])))
    .orderBy(desc(pend), desc(d.createdAt), desc(d.id))
    .limit(size + 1);
  const p = finishPage(rows, size, (r) => [r.d.status === "pending" ? 1 : 0, r.d.createdAt.toISOString(), r.d.id]);
  return { ...p, rows: p.rows.map(toRow) };
}

export async function setDocumentStatus(db: DB, scope: Scope, id: string, status: DocumentStatus, ip = "") {
  if (!isAdmin(scope)) throw new AuthzError();
  if (!isUuid(id) || !["pending", "verified", "rejected"].includes(status)) throw new UserError("Document not found.");
  const [d] = await db.select().from(studentDocuments).where(and(eq(studentDocuments.id, id), isNull(studentDocuments.deletedAt), branchCond(scope, studentDocuments.branchId)));
  if (!d) throw new UserError("Document not found.");
  await db.update(studentDocuments).set({ status }).where(eq(studentDocuments.id, id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: d.branchId, action: `document.${status}`, entity: "student_document", entityId: id, ip });
}

/** A short-lived link to open a document. Allowed: the student themselves, a parent linked to that student, an admin of the student's branch. Anything else is null (a 404). */
export async function documentLink(db: DB, viewer: { id: string; role: string }, scope: Scope, id: string, disposition: Disposition = "attachment", now = Date.now()): Promise<{ url: string } | null> {
  if (!isUuid(id)) return null;
  const [d] = await db.select().from(studentDocuments).where(and(eq(studentDocuments.id, id), isNull(studentDocuments.deletedAt)));
  if (!d) return null;
  let ok = false;
  if (viewer.role === "student") ok = (await studentContext(db, viewer.id))?.studentId === d.studentId;
  else if (viewer.role === "parent") ok = (await parentChildren(db, viewer.id)).some((k) => k.studentId === d.studentId);
  else ok = isAdmin(scope) && (scope.all || scope.branchIds.includes(d.branchId));
  if (!ok) return null;
  return { url: await storeFor(d.storageKind).signedGetUrl(d.storageKey, { userId: viewer.id, disposition, filename: d.filename, now }) };
}
