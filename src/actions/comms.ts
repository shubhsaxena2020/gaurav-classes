"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import { clientIp, getUser, requirePerm, scopeOf } from "@/lib/auth";
import { AuthzError, toActionError, type ActionState } from "@/lib/action";
import { limitUser } from "@/lib/rate-limit";
import { getT } from "@/lib/locale";
import { studentContext } from "@/server/access";
import { ANNOUNCEMENT_CATEGORIES, createAnnouncement, removeAnnouncement, republishAnnouncement } from "@/server/announcements";
import { kickDrain } from "@/server/kick";
import { makePrivate, moderateNote, NoteUploadError, removeMyNote, requestShare, uploadNote } from "@/server/notes";
import { draftFeeReminders } from "@/server/ai/fee-reminders";
import { approveDraft, generateMcqDrafts, rejectDraft } from "@/server/ai/mcq";
import { setSwitch } from "@/server/ai/service";

const uuid = z.string().uuid();

// ---------------------------------------------------------------------------------------------
// Announcements (staff)
// ---------------------------------------------------------------------------------------------
export async function postAnnouncementAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("announcements.manage");
    const target = z.enum(["all", "branch", "course", "batch"]).parse(fd.get("target"));
    const category = z.enum(ANNOUNCEMENT_CATEGORIES).catch("general").parse(fd.get("category"));
    // Checkboxes: a form that sends none of the three is refused by createAnnouncement ("pick who the notice is for").
    const audience = { students: fd.get("forStudents") === "1", parents: fd.get("forParents") === "1", teachers: fd.get("forTeachers") === "1" };
    await createAnnouncement(
      await getDb(),
      scopeOf(u),
      {
        target,
        branchId: String(fd.get("branchId") ?? ""),
        batchId: String(fd.get("batchId") ?? ""),
        programmeId: String(fd.get("programmeId") ?? ""),
        title: String(fd.get("title") ?? ""),
        body: String(fd.get("body") ?? ""),
        pinned: fd.get("pinned") === "1",
        category,
        audience,
        expiresOn: String(fd.get("expiresOn") ?? ""),
      },
      await clientIp(),
    );
    revalidatePath("/announcements");
    kickDrain();
    return { ok: true, message: "Announcement posted." };
  } catch (e) {
    return toActionError(e);
  }
}

export async function removeAnnouncementAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("announcements.manage");
    await removeAnnouncement(await getDb(), scopeOf(u), String(fd.get("id")), await clientIp());
    revalidatePath("/announcements");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function republishAnnouncementAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("announcements.manage");
    await republishAnnouncement(await getDb(), scopeOf(u), String(fd.get("id")), await clientIp());
    revalidatePath("/announcements");
    revalidatePath("/notices");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

// ---------------------------------------------------------------------------------------------
// Student notes: staff moderation
// ---------------------------------------------------------------------------------------------
export async function moderateNoteAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("notes.review");
    const decision = z.enum(["approve", "reject"]).parse(fd.get("decision"));
    await moderateNote(await getDb(), scopeOf(u), String(fd.get("id")), decision, await clientIp());
    revalidatePath("/notes");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

// ---------------------------------------------------------------------------------------------
// Student notes: the student's own screen (plain forms, work without JavaScript)
// ---------------------------------------------------------------------------------------------
async function studentOnly() {
  const u = await getUser();
  if (!u || u.role !== "student") throw new AuthzError();
  limitUser("student", u.id);
  const db = await getDb();
  const ctx = await studentContext(db, u.id);
  if (!ctx) throw new AuthzError();
  return { db, ctx };
}

export async function uploadNoteAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const { t } = await getT();
  try {
    const { db, ctx } = await studentOnly();
    limitUser("uploads", ctx.studentId, "uploads");
    const file = fd.get("file");
    if (!(file instanceof File) || file.size === 0) return { error: t("notes.err.empty") };
    if (file.size > 3 * 1024 * 1024) return { error: t("notes.err.size") };
    await uploadNote(db, ctx, { batchId: String(fd.get("batchId") ?? ""), title: String(fd.get("title") ?? ""), file: { bytes: Buffer.from(await file.arrayBuffer()), name: file.name }, share: fd.get("share") === "1" }, await clientIp());
    revalidatePath("/learn/notes");
    return { ok: true, message: t("notes.saved") };
  } catch (e) {
    if (e instanceof NoteUploadError) return { error: t(`notes.err.${e.code}` as "notes.err.type") };
    toActionError(e); // re-throws Next.js control-flow errors; anything else gets the generic message
    return { error: t("notes.err.other") };
  }
}

export async function shareNoteAction(fd: FormData): Promise<ActionState> {
  try {
    const { db, ctx } = await studentOnly();
    await requestShare(db, ctx, String(fd.get("id")), await clientIp());
    revalidatePath("/learn/notes");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function privateNoteAction(fd: FormData): Promise<ActionState> {
  try {
    const { db, ctx } = await studentOnly();
    await makePrivate(db, ctx, String(fd.get("id")), await clientIp());
    revalidatePath("/learn/notes");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function removeNoteAction(fd: FormData): Promise<ActionState> {
  try {
    const { db, ctx } = await studentOnly();
    await removeMyNote(db, ctx, String(fd.get("id")), await clientIp());
    revalidatePath("/learn/notes");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

// ---------------------------------------------------------------------------------------------
// AI: switches, fee-reminder drafts, MCQ drafts
// ---------------------------------------------------------------------------------------------
export async function setAiSwitchAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("ai.manage");
    await setSwitch(await getDb(), scopeOf(u), String(fd.get("branchId")), String(fd.get("feature")), fd.get("enabled") === "1", await clientIp());
    revalidatePath("/ai");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function draftRemindersAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("fees.view");
    const r = await draftFeeReminders(await getDb(), scopeOf(u), { branchId: String(fd.get("branchId") ?? ""), onlyOverdue: fd.get("overdue") === "1", ip: await clientIp() });
    return { ok: true, data: r };
  } catch (e) {
    return toActionError(e);
  }
}

export async function generateMcqAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("tests.manage");
    const difficulty = z.enum(["easy", "medium", "hard"]).parse(fd.get("difficulty"));
    const r = await generateMcqDrafts(await getDb(), scopeOf(u), {
      batchId: String(fd.get("batchId") ?? ""),
      subjectId: String(fd.get("subjectId") ?? ""),
      chapter: String(fd.get("chapter") ?? ""),
      notes: String(fd.get("notes") ?? ""),
      count: Number(fd.get("count")) || 5,
      difficulty,
      ip: await clientIp(),
    });
    revalidatePath("/tests/ai");
    return { ok: true, message: `${r.drafts.length} draft questions saved below. They are not in the question bank until you approve them.` };
  } catch (e) {
    return toActionError(e);
  }
}

export async function approveDraftAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("tests.manage");
    await approveDraft(await getDb(), scopeOf(u), uuid.parse(fd.get("id")), await clientIp());
    revalidatePath("/tests/ai");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function rejectDraftAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("tests.manage");
    await rejectDraft(await getDb(), scopeOf(u), uuid.parse(fd.get("id")), await clientIp());
    revalidatePath("/tests/ai");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}
