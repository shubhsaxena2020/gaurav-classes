"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { toActionError, type ActionState } from "@/lib/action";
import { saveSheet } from "@/server/attendance";
import { addSlot, removeSlot } from "@/server/timetable";

const uuid = z.string().uuid();

export async function saveAttendanceAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("attendance.mark");
    const batchId = uuid.parse(fd.get("batchId"));
    const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(fd.get("date"));
    const ids = (name: string) => fd.getAll(name).map(String).filter((x) => uuid.safeParse(x).success);
    const occurrenceId = uuid.safeParse(fd.get("occurrenceId")).success ? String(fd.get("occurrenceId")) : null;
    const r = await saveSheet(await getDb(), scopeOf(u), batchId, date, { absentIds: ids("absent"), lateIds: ids("late"), leaveIds: ids("leave"), medicalIds: ids("medical"), occurrenceId }, await clientIp());
    revalidatePath("/attendance");
    const extra = [r.leave && `${r.leave} leave`, r.medical && `${r.medical} medical`].filter(Boolean).join(", ");
    return { ok: true, message: `Saved: ${r.present} present, ${r.absent} absent, ${r.late} late${extra ? `, ${extra}` : ""}.`, data: r };
  } catch (e) {
    return toActionError(e);
  }
}

const SlotSchema = z.object({
  batchId: uuid,
  weekday: z.coerce.number().int().min(1).max(7),
  start: z.string().trim().min(1, "Enter a start time"),
  end: z.string().trim().min(1, "Enter an end time"),
  room: z.string().trim().max(40).default(""),
  teacherId: z.string().default(""),
  subject: z.string().trim().max(60).default(""),
});

export async function addSlotAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("timetable.manage");
    const p = SlotSchema.parse(Object.fromEntries([...fd.entries()].filter(([k, v]) => typeof v === "string" && !k.startsWith("$ACTION"))));
    await addSlot(await getDb(), scopeOf(u), { batchId: p.batchId, weekday: p.weekday, start: p.start, end: p.end, room: p.room, teacherId: uuid.safeParse(p.teacherId).success ? p.teacherId : null, subject: p.subject }, await clientIp());
    revalidatePath("/timetable");
    return { ok: true, message: "Class added to the timetable." };
  } catch (e) {
    return toActionError(e);
  }
}

export async function removeSlotAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("timetable.manage");
    await removeSlot(await getDb(), scopeOf(u), String(fd.get("id")), await clientIp());
    revalidatePath("/timetable");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}
