"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { toActionError, type ActionState } from "@/lib/action";
import { addExtraClass, cancelOccurrence, changeRoom, rescheduleOccurrence, revertException, substituteTeacher } from "@/server/occurrences";
import { kickDrain } from "@/server/kick";
import { roomFor } from "@/server/live-classes";
import { editLiveRoom, finishLiveAction } from "@/server/live-changes";

const obj = (fd: FormData) => Object.fromEntries([...fd.entries()].filter(([k, v]) => typeof v === "string" && !k.startsWith("$ACTION"))) as Record<string, string>;
const uuid = z.string().uuid();
const done = (message: string): ActionState => {
  kickDrain();
  revalidatePath("/timetable");
  revalidatePath("/attendance");
  return { ok: true, message };
};

export async function cancelClassAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("timetable.change");
    const p = obj(fd);
    await cancelOccurrence(await getDb(), scopeOf(u), { occurrenceId: uuid.parse(p.occurrenceId), reasonCode: p.reasonCode ?? "", note: p.note }, await clientIp());
    return done("Class cancelled.");
  } catch (e) {
    return toActionError(e);
  }
}

/** A planned live class that was made by mistake, or will not happen. Timetable lessons are cancelled separately. */
export async function cancelLiveClassAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("live.host");
    const id = uuid.parse(obj(fd).id);
    const db = await getDb(), scope = scopeOf(u);
    const managed = (await roomFor(db, scope, id)).managed;
    await editLiveRoom(db, scope, id, { op: "cancel" });
    const result = { message: "Class cancelled.", link: { href: "/classes/" + id, label: "", google: "cancel" as const } };
    if (managed) await finishLiveAction(db, scope, result);
    kickDrain();
    revalidatePath("/classes");
    revalidatePath("/classes/" + id);
    return { ok: true, message: result.message };
  } catch (e) {
    return toActionError(e);
  }
}

export async function moveClassAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("timetable.change");
    const p = obj(fd);
    await rescheduleOccurrence(
      await getDb(),
      scopeOf(u),
      { occurrenceId: uuid.parse(p.occurrenceId), date: p.moveDate ?? "", start: p.moveStart ?? "", end: p.moveEnd ?? "", room: p.moveRoom, reasonCode: p.reasonCode ?? "", note: p.note },
      await clientIp(),
    );
    return done("Class moved.");
  } catch (e) {
    return toActionError(e);
  }
}

export async function extraClassAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("timetable.change");
    const p = obj(fd);
    await addExtraClass(
      await getDb(),
      scopeOf(u),
      { batchId: uuid.parse(p.extraBatchId), date: p.extraDate ?? "", start: p.extraStart ?? "", end: p.extraEnd ?? "", room: p.extraRoom, teacherId: uuid.safeParse(p.extraTeacherId).success ? p.extraTeacherId : null, subject: p.extraSubject, countsForAttendance: p.extraCounts !== "0", reasonCode: p.reasonCode ?? "", note: p.note },
      await clientIp(),
    );
    return done("Extra class added.");
  } catch (e) {
    return toActionError(e);
  }
}

export async function substituteClassAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("timetable.change");
    const p = obj(fd);
    await substituteTeacher(await getDb(), scopeOf(u), { occurrenceId: uuid.parse(p.occurrenceId), teacherId: uuid.parse(p.coverTeacherId), reasonCode: p.reasonCode ?? "", note: p.note }, await clientIp());
    return done("Substitute teacher set.");
  } catch (e) {
    return toActionError(e);
  }
}

export async function roomClassAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("timetable.change");
    const p = obj(fd);
    await changeRoom(await getDb(), scopeOf(u), { occurrenceId: uuid.parse(p.occurrenceId), room: p.newRoom ?? "", reasonCode: p.reasonCode ?? "", note: p.note }, await clientIp());
    return done("Room changed.");
  } catch (e) {
    return toActionError(e);
  }
}

export async function revertChangeAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("timetable.change");
    await revertException(await getDb(), scopeOf(u), uuid.parse(obj(fd).exceptionId), await clientIp());
    return done("Change undone.");
  } catch (e) {
    return toActionError(e);
  }
}
