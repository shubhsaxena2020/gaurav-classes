"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import { clientIp, getUser, requirePerm, scopeOf } from "@/lib/auth";
import { AuthzError, toActionError, type ActionState } from "@/lib/action";
import { limitUser } from "@/lib/rate-limit";
import { parseIstLocal } from "@/lib/money";
import { addChapter, addItem, removeChapter, removeItem, saveProgress, setItemPublication } from "@/server/content";

const uuid = z.string().uuid();

/** "2026-12-05T18:30" typed in India time (the centre's time zone) -> a real instant. */
function istToDate(v: string): Date | null {
  return parseIstLocal(v);
}

export async function addChapterAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("content.manage");
    await addChapter(await getDb(), scopeOf(u), uuid.parse(fd.get("batchId")), String(fd.get("title") ?? ""), await clientIp());
    revalidatePath("/content");
    return { ok: true, message: "Chapter added." };
  } catch (e) {
    return toActionError(e);
  }
}

export async function removeChapterAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("content.manage");
    await removeChapter(await getDb(), scopeOf(u), String(fd.get("id")), await clientIp());
    revalidatePath("/content");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function addItemAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("content.manage");
    const type = z.enum(["video", "notes", "dpp", "link"]).parse(fd.get("type"));
    const publish = z.enum(["draft", "now", "schedule"]).parse(fd.get("publish"));
    const file = fd.get("file");
    if (file instanceof File && file.size > 0) limitUser("uploads", u.id, "uploads");
    const bytes = file instanceof File && file.size > 0 ? Buffer.from(await file.arrayBuffer()) : undefined;
    await addItem(
      await getDb(),
      scopeOf(u),
      uuid.parse(fd.get("batchId")),
      {
        chapterId: String(fd.get("chapterId") ?? ""),
        type,
        title: String(fd.get("title") ?? ""),
        lang: fd.get("lang") === "hi" ? "hi" : "en",
        source: String(fd.get("source") ?? ""),
        file: bytes ? { bytes, name: (file as File).name } : undefined,
        allowDownload: fd.get("allowDownload") === "1",
        publish,
        publishAt: istToDate(String(fd.get("publishAt") ?? "")),
      },
      await clientIp(),
    );
    revalidatePath("/content");
    return { ok: true, message: publish === "draft" ? "Saved as a draft (students cannot see it yet)." : publish === "now" ? "Published." : "Scheduled." };
  } catch (e) {
    return toActionError(e);
  }
}

export async function setPublicationAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("content.manage");
    const mode = z.enum(["draft", "now", "schedule"]).parse(fd.get("mode"));
    await setItemPublication(await getDb(), scopeOf(u), String(fd.get("id")), { mode, at: istToDate(String(fd.get("publishAt") ?? "")) }, await clientIp());
    revalidatePath("/content");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function removeItemAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("content.manage");
    await removeItem(await getDb(), scopeOf(u), String(fd.get("id")), await clientIp());
    revalidatePath("/content");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

/** Called by the player every few seconds; students only. Returns nothing the client needs. */
export async function saveProgressAction(itemId: string, seconds: number, completed: boolean) {
  const u = await getUser();
  if (!u || u.role !== "student") throw new AuthzError();
  limitUser("student", u.id);
  await saveProgress(await getDb(), u.id, itemId, seconds, completed);
}
