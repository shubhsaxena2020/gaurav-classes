"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { getDb } from "@/db";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { toActionError, type ActionState } from "@/lib/action";
import { limitUser } from "@/lib/rate-limit";
import { CHILD_COOKIE } from "@/lib/family";
import type { Permission } from "@/lib/permissions";
import { AuthzError } from "@/lib/errors";
import { parentChildren, viewerContext } from "@/server/access";
import { addKeyContact, removeKeyContact, saveBranchContact } from "@/server/contacts";
import { addRemark, editRemark, removeRemark } from "@/server/remarks";
import { createHomework, removeHomework, setHomeworkDone, setHomeworkLock } from "@/server/homework";
import { MAX_WIN_PHOTO_BYTES, postWin, removeWin, republishWin } from "@/server/wins";
import { removeFamilyDocument, setDocumentStatus, uploadDocument, MAX_DOCUMENT_BYTES, type DocumentStatus } from "@/server/documents";

const s = (fd: FormData, k: string) => (typeof fd.get(k) === "string" ? (fd.get(k) as string) : "");

/** Every R3 action funnels through here: permission, scope, the work, then one ActionState for the toast. Expected refusals come back as { error }, nothing leaks. */
async function staffRun(perm: Permission, paths: string[], message: string, fn: (scope: ReturnType<typeof scopeOf>, ip: string, db: Awaited<ReturnType<typeof getDb>>) => Promise<unknown>): Promise<ActionState> {
  try {
    const u = await requirePerm(perm);
    await fn(scopeOf(u), await clientIp(), await getDb());
    for (const p of paths) revalidatePath(p);
    return { ok: true, message };
  } catch (e) {
    return toActionError(e);
  }
}

/** The family side: the student themselves, or the linked child the parent picked (re-checked here, never trusted from the form). */
async function familyRun(perm: Permission, paths: string[], message: string, fn: (a: { db: Awaited<ReturnType<typeof getDb>>; ctx: NonNullable<Awaited<ReturnType<typeof viewerContext>>>; user: { id: string; name: string; role: string }; ip: string }) => Promise<unknown>): Promise<ActionState> {
  try {
    const user = await requirePerm(perm);
    const db = await getDb();
    const kids = user.role === "parent" ? await parentChildren(db, user.id) : [];
    const remembered = user.role === "parent" ? (await cookies()).get(CHILD_COOKIE)?.value : undefined;
    const ctx = await viewerContext(db, user, kids.find((k) => k.studentId === remembered)?.studentId);
    if (!ctx) throw new AuthzError();
    await fn({ db, ctx, user, ip: await clientIp() });
    for (const p of paths) revalidatePath(p);
    return { ok: true, message };
  } catch (e) {
    return toActionError(e);
  }
}

// Contacts (admins)
export async function saveContactAction(_: ActionState, fd: FormData) {
  return staffRun("contacts.manage", ["/contacts"], "Contact details saved", (sc, ip, db) => saveBranchContact(db, sc, { branchId: s(fd, "branchId"), officePhone: s(fd, "officePhone"), whatsapp: s(fd, "whatsapp"), email: s(fd, "email"), timings: s(fd, "timings"), mapUrl: s(fd, "mapUrl") }, ip));
}
export async function addKeyContactAction(_: ActionState, fd: FormData) {
  return staffRun("contacts.manage", ["/contacts"], "Contact added", (sc, ip, db) => addKeyContact(db, sc, { branchId: s(fd, "branchId"), role: s(fd, "role"), name: s(fd, "name"), phone: s(fd, "phone") }, ip));
}
export async function removeKeyContactAction(fd: FormData) {
  return staffRun("contacts.manage", ["/contacts"], "Contact removed", (sc, ip, db) => removeKeyContact(db, sc, s(fd, "id"), ip));
}

// Remarks (teachers write; the server refuses anyone else)
export async function addRemarkAction(_: ActionState, fd: FormData) {
  return staffRun("remarks.view", ["/remarks"], "Remark saved", (sc, ip, db) => addRemark(db, sc, { studentId: s(fd, "studentId"), body: s(fd, "body") }, ip));
}
export async function editRemarkAction(_: ActionState, fd: FormData) {
  return staffRun("remarks.view", ["/remarks", "/progress"], "Remark updated", (sc, ip, db) => editRemark(db, sc, { id: s(fd, "id"), body: s(fd, "body") }, ip));
}
export async function removeRemarkAction(fd: FormData) {
  return staffRun("remarks.view", ["/remarks", "/progress"], "Remark removed", (sc, ip, db) => removeRemark(db, sc, s(fd, "id"), ip));
}

// Homework
export async function createHomeworkAction(_: ActionState, fd: FormData) {
  return staffRun("homework.manage", ["/homework"], "Homework assigned", (sc, ip, db) => createHomework(db, sc, { batchId: s(fd, "batchId"), subject: s(fd, "subject"), title: s(fd, "title"), details: s(fd, "details"), dueOn: s(fd, "dueOn"), linkUrl: s(fd, "linkUrl"), lockAfterDue: s(fd, "lockAfterDue") === "on" }, ip));
}
export async function removeHomeworkAction(fd: FormData) {
  return staffRun("homework.manage", ["/homework"], "Homework removed", (sc, ip, db) => removeHomework(db, sc, s(fd, "id"), ip));
}
export async function setHomeworkLockAction(fd: FormData) {
  const locked = s(fd, "locked") === "1";
  return staffRun("homework.manage", ["/homework"], locked ? "Submissions closed" : "Submissions reopened", (sc, ip, db) => setHomeworkLock(db, sc, s(fd, "id"), locked, ip));
}
export async function setHomeworkDoneAction(fd: FormData) {
  const done = s(fd, "done") === "1";
  return familyRun("homework.view", ["/homework", "/home"], done ? "Marked as done" : "Marked as not done", ({ db, ctx, user }) => setHomeworkDone(db, ctx, user.role, s(fd, "id"), done));
}

// Wins (admins)
export async function postWinAction(_: ActionState, fd: FormData) {
  const file = fd.get("photo");
  const hasPhoto = file instanceof File && file.size > 0;
  if (hasPhoto && file.size > MAX_WIN_PHOTO_BYTES) return { error: `The photo is larger than ${MAX_WIN_PHOTO_BYTES / 1024 / 1024} MB.` };
  const photo = hasPhoto ? { bytes: Buffer.from(await file.arrayBuffer()), name: file.name } : null;
  return staffRun("wins.manage", ["/wins", "/home", "/results"], "Win posted", (sc, ip, db) => postWin(db, sc, { branchId: s(fd, "branchId") || null, studentName: s(fd, "studentName"), showName: s(fd, "showName") === "on", exam: s(fd, "exam"), result: s(fd, "result"), showPublic: s(fd, "showPublic") === "on", photo }, ip));
}
export async function removeWinAction(fd: FormData) {
  return staffRun("wins.manage", ["/wins", "/home", "/results"], "Win removed", (sc, ip, db) => removeWin(db, sc, s(fd, "id"), ip));
}

export async function republishWinAction(fd: FormData) {
  return staffRun("wins.manage", ["/wins", "/home", "/results"], "Win republished", (sc, ip, db) => republishWin(db, sc, s(fd, "id"), ip));
}

// Documents
export async function uploadDocumentAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a file." };
  if (file.size > MAX_DOCUMENT_BYTES) return { error: `The file is larger than ${MAX_DOCUMENT_BYTES / 1024 / 1024} MB.` };
  const bytes = Buffer.from(await file.arrayBuffer());
  return familyRun("documents.view", ["/documents"], "Document uploaded", async ({ db, ctx, user, ip }) => {
    limitUser("uploads", ctx.studentId, "uploads");
    await uploadDocument(db, ctx, user, { category: s(fd, "category"), file: { bytes, name: file.name } }, ip);
  });
}
export async function removeDocumentAction(fd: FormData) {
  return familyRun("documents.view", ["/documents"], "Document removed", ({ db, ctx, user, ip }) => removeFamilyDocument(db, ctx, user, s(fd, "id"), ip));
}
export async function setDocumentStatusAction(fd: FormData) {
  const status = s(fd, "status") as DocumentStatus;
  return staffRun("documents.view", ["/documents"], status === "verified" ? "Document verified" : "Document updated", (sc, ip, db) => setDocumentStatus(db, sc, s(fd, "id"), status, ip));
}
