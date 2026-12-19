import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { branches, wins } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { NOTE_EXT, NOTE_MIME, sniffNoteFile } from "@/lib/file-sniff";
import { noNul } from "@/lib/utils";
import { isUuid, parentChildren, studentContext } from "./access";
import { afterCursor, decodeCursor, finishPage, type Page } from "./paging";
import { assertLiveBranch } from "./live-branch";
import { branchCond, type Scope } from "./scope";
import { newFileKey, storeFor, uploadStore } from "./storage";

export type WinInput = { branchId: string | null; studentName: string; showName: boolean; exam: string; result: string; showPublic: boolean; /** Optional photo (PNG or JPEG). */ photo?: { bytes: Buffer; name: string } | null };

/** A win photo is a small picture, not a document: a smaller ceiling than the 3 MB locker. */
export const MAX_WIN_PHOTO_BYTES = 2 * 1024 * 1024;

export type Win = { id: string; branchName: string; /** What the family sees: the real name only with consent, otherwise "A student". */ shownName: string; studentName: string; showName: boolean; showPublic: boolean; exam: string; result: string; createdAt: Date; hasPhoto: boolean; /** R9: a private win from before the centres were merged: staff only until republished. */ audienceFrozen: boolean };

const isAdmin = (s: Scope) => s.role === "super_admin" || s.role === "branch_admin";
const toWin = (r: { w: typeof wins.$inferSelect; branchName: string | null }): Win => ({ id: r.w.id, branchName: r.branchName ?? "All branches", shownName: r.w.showName ? r.w.studentName : "A student", studentName: r.w.studentName, showName: r.w.showName, showPublic: r.w.showPublic, exam: r.w.exam, result: r.w.result, createdAt: r.w.createdAt, hasPhoto: !!r.w.photoStorageKey, audienceFrozen: r.w.audienceFrozen });

/** An admin posts an achievement. The name is shown to others only if `showName` (the family's consent) is set. A win for every branch is the owner's to post. */
export async function postWin(db: DB, scope: Scope, input: WinInput, ip = "") {
  if (!isAdmin(scope)) throw new AuthzError();
  const studentName = noNul(input.studentName).trim();
  const exam = noNul(input.exam).trim();
  const result = noNul(input.result).trim();
  if (studentName.length < 2 || studentName.length > 80) throw new UserError("Enter the student's name.");
  if (exam.length < 2 || exam.length > 80) throw new UserError("Enter the exam, for example JEE Main 2026.");
  if (result.length < 1 || result.length > 80) throw new UserError("Enter the rank or score, for example AIR 412.");
  let branchId: string | null = null;
  if (input.branchId) {
    if (!isUuid(input.branchId)) throw new UserError("Pick a branch.");
    await assertLiveBranch(db, scope, input.branchId);
    branchId = input.branchId;
  } else if (scope.role !== "super_admin") throw new UserError("Pick a branch.");
  // The photo is checked before anything is written: PNG or JPEG by its bytes (a name that disagrees is refused), at most 2 MB.
  let photo: { kind: string; key: string; type: string } | null = null;
  const id = randomUUID();
  if (input.photo) {
    const { bytes, name } = input.photo;
    if (!bytes.length) throw new UserError("Choose a photo.");
    if (bytes.length > MAX_WIN_PHOTO_BYTES) throw new UserError(`The photo is larger than ${MAX_WIN_PHOTO_BYTES / 1024 / 1024} MB.`);
    const kind = sniffNoteFile(bytes);
    if (kind !== "png" && kind !== "jpg") throw new UserError("The photo must be a PNG or JPEG picture.");
    const ext = /\.([A-Za-z0-9]{1,5})$/.exec(name.trim())?.[1]?.toLowerCase();
    if (!ext || !NOTE_EXT[kind].includes(ext)) throw new UserError("The file name does not match what the file really is.");
    const store = uploadStore();
    const key = newFileKey(id, kind).replace(/^batch\//, "wins/");
    await store.put(key, bytes, NOTE_MIME[kind]);
    photo = { kind: store.kind, key, type: NOTE_MIME[kind] };
  }
  const [row] = await db.insert(wins).values({ id, branchId, studentName, showName: input.showName, exam, result, showPublic: input.showPublic && input.showName, photoStorageKind: photo?.kind ?? "", photoStorageKey: photo?.key ?? "", photoContentType: photo?.type ?? "", createdBy: scope.userId, createdByName: scope.userName }).returning({ id: wins.id });
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId, action: "win.post", entity: "win", entityId: row.id, details: { showName: input.showName, showPublic: input.showPublic && input.showName, photo: !!photo }, ip });
  return row;
}

/** Shows a frozen (pre-merge, private) win to its branch's families again. Admins only, audited. */
export async function republishWin(db: DB, scope: Scope, id: string, ip = "") {
  if (!isAdmin(scope)) throw new AuthzError();
  if (!isUuid(id)) throw new UserError("Win not found.");
  const [w] = await db.select().from(wins).where(and(eq(wins.id, id), isNull(wins.deletedAt)));
  if (!w) throw new UserError("Win not found.");
  if (!w.audienceFrozen) throw new UserError("This win is already shown to its normal audience.");
  if (w.branchId ? !scope.all && !scope.branchIds.includes(w.branchId) : scope.role !== "super_admin") throw new AuthzError();
  await db.update(wins).set({ audienceFrozen: false }).where(eq(wins.id, id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: w.branchId, action: "win.republish", entity: "win", entityId: id, details: { frozenBranchId: w.frozenBranchId }, ip });
}

export async function removeWin(db: DB, scope: Scope, id: string, ip = "") {
  if (!isAdmin(scope)) throw new AuthzError();
  if (!isUuid(id)) throw new UserError("Win not found.");
  const [w] = await db.select().from(wins).where(and(eq(wins.id, id), isNull(wins.deletedAt)));
  if (!w) throw new UserError("Win not found.");
  if (w.branchId ? !scope.all && !scope.branchIds.includes(w.branchId) : scope.role !== "super_admin") throw new AuthzError();
  await db.update(wins).set({ deletedAt: new Date() }).where(eq(wins.id, id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: w.branchId, action: "win.remove", entity: "win", entityId: id, ip });
}

async function page(db: DB, where: ReturnType<typeof and>, cursor: string | null | undefined, size: number): Promise<Page<Win>> {
  const n = Math.max(1, Math.min(50, size));
  const rows = await db
    .select({ w: wins, branchName: branches.name })
    .from(wins)
    .leftJoin(branches, eq(branches.id, wins.branchId))
    .where(and(isNull(wins.deletedAt), where, afterCursor([sql`${wins.createdAt}`, sql`${wins.id}`], decodeCursor(cursor, 2), "desc", ["timestamptz", "uuid"])))
    .orderBy(desc(wins.createdAt), desc(wins.id))
    .limit(n + 1);
  const p = finishPage(rows, n, (r) => [r.w.createdAt.toISOString(), r.w.id]);
  return { ...p, rows: p.rows.map(toWin) };
}

/** Staff: wins of their branches and of the whole centre, with the real names (they are staff). */
export const staffWins = (db: DB, scope: Scope, cursor?: string | null, size = 20) => page(db, scope.all ? undefined : or(isNull(wins.branchId), branchCond(scope, wins.branchId)), cursor, size);
/** A student or parent: wins of their branch and of the whole centre; names only with consent. */
export async function familyWins(db: DB, branchId: string, cursor?: string | null, size = 20): Promise<Page<Win>> {
  const p = await page(db, and(or(isNull(wins.branchId), eq(wins.branchId, branchId)), eq(wins.audienceFrozen, false)), cursor, size);
  // The real name never leaves the server for a family login unless the family agreed to show it.
  return { ...p, rows: p.rows.map((w) => ({ ...w, studentName: w.shownName, hasPhoto: w.hasPhoto && w.showName })) };
}

export type PublicWin = { id: string; firstName: string; exam: string; result: string; branchName: string; year: string; hasPhoto: boolean };

/**
 * The public results page. Only wins an admin marked "show on the public page" (which needs the family's name consent) and only what a stranger may
 * learn: the first name, the exam, the result and the branch. Never the surname, the class or any id of the student.
 */
export async function publicWins(db: DB, cursor?: string | null, size = 24): Promise<Page<PublicWin>> {
  const p = await page(db, and(eq(wins.showPublic, true), eq(wins.showName, true)), cursor, size);
  return { ...p, rows: p.rows.map((w) => ({ id: w.id, firstName: w.studentName.trim().split(/\s+/)[0] ?? "", exam: w.exam, result: w.result, branchName: w.branchName, year: w.createdAt.toISOString().slice(0, 4), hasPhoto: w.hasPhoto })) };
}

/**
 * Which stored file is the photo of a win, if this viewer may see it. Public wins: anyone. Otherwise a signed-in viewer: staff of the win's branch (or any
 * staff for a centre-wide win), or a student or parent of that branch, and for them only when the family agreed to show the name. Everything else is null (a 404).
 */
export async function winPhoto(db: DB, viewer: { id: string; role: string } | null, scope: Scope | null, id: string): Promise<{ kind: string; key: string; contentType: string; isPublic: boolean } | null> {
  if (!isUuid(id)) return null;
  const [w] = await db.select().from(wins).where(and(eq(wins.id, id), isNull(wins.deletedAt)));
  if (!w || !w.photoStorageKey) return null;
  const file = { kind: w.photoStorageKind, key: w.photoStorageKey, contentType: w.photoContentType || "image/jpeg" };
  if (w.showPublic && w.showName) return { ...file, isPublic: true };
  if (!viewer) return null;
  if (viewer.role === "student" || viewer.role === "parent") {
    if (!w.showName || w.audienceFrozen) return null;
    const branches = viewer.role === "student" ? [(await studentContext(db, viewer.id))?.branchId] : (await parentChildren(db, viewer.id)).map((k) => k.branchId);
    return (w.branchId === null && branches.some(Boolean)) || branches.includes(w.branchId ?? "") ? { ...file, isPublic: false } : null;
  }
  if (!scope) return null;
  const ok = scope.all || w.branchId === null || scope.branchIds.includes(w.branchId);
  return ok && ["super_admin", "branch_admin", "teacher"].includes(scope.role) ? { ...file, isPublic: false } : null;
}

/** Reads the photo bytes server-side (demo store: from memory; R2 or Supabase: through a short-lived signed link nobody else sees). */
export async function readWinPhoto(file: { kind: string; key: string }): Promise<Buffer | null> {
  if (file.kind === "demo") {
    const { readDemoFile } = await import("./storage");
    return readDemoFile(file.key)?.bytes ?? null;
  }
  const url = await storeFor(file.kind).signedGetUrl(file.key, { userId: "wins", disposition: "inline", filename: "photo" });
  const res = await fetch(url);
  return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
}
