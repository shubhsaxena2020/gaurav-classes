"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { toActionError, type ActionState } from "@/lib/action";
import { applyBulk, revertBulk } from "@/server/bulk";
import { publishClosure, revertClosure } from "@/server/closures";
import { kickDrain } from "@/server/kick";

const obj = (fd: FormData) => Object.fromEntries([...fd.entries()].filter(([k, v]) => typeof v === "string" && !k.startsWith("$ACTION"))) as Record<string, string>;
const uuid = z.string().uuid();
const classes = (n: number) => `${n} ${n === 1 ? "class" : "classes"}`;
const done = (message: string): ActionState => {
  kickDrain();
  for (const p of ["/timetable", "/timetable/closures", "/timetable/bulk", "/attendance", "/home"]) revalidatePath(p);
  return { ok: true, message };
};

export async function publishClosureAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("schedule.bulk");
    const p = obj(fd);
    const r = await publishClosure(
      await getDb(),
      scopeOf(u),
      { branchId: p.branchId && p.branchId !== "all" ? uuid.parse(p.branchId) : null, dateFrom: p.dateFrom ?? "", dateTo: p.dateTo ?? "", title: p.title ?? "", kind: (p.kind ?? "") as "holiday", note: p.note },
      await clientIp(),
    );
    return done(`Closure published: ${classes(r.cancelled)} cancelled${r.kept ? `, ${classes(r.kept)} kept because attendance was already taken` : ""}.`);
  } catch (e) {
    return toActionError(e);
  }
}

export async function revertClosureAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("schedule.bulk");
    const r = await revertClosure(await getDb(), scopeOf(u), uuid.parse(obj(fd).closureId), await clientIp());
    return done(`Closure undone: ${classes(r.restored)} restored.`);
  } catch (e) {
    return toActionError(e);
  }
}

export async function applyBulkAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("schedule.bulk");
    const p = obj(fd);
    const expected = Number(p.expectedCount);
    const r = await applyBulk(
      await getDb(),
      scopeOf(u),
      {
        branchId: uuid.parse(p.branchId),
        mode: p.mode === "swap" ? "swap" : "shift",
        batchId: p.batchId || null,
        teacherId: p.teacherId || null,
        dateFrom: p.dateFrom ?? "",
        dateTo: p.dateTo ?? "",
        dayOffset: Number(p.dayOffset || 0),
        minuteOffset: Number(p.minuteOffset || 0),
        room: p.room,
        toTeacherId: p.toTeacherId || null,
        reasonCode: p.reasonCode ?? "",
        note: p.note,
        expectedCount: p.expectedCount && Number.isFinite(expected) ? expected : undefined,
        expectedDigest: p.expectedDigest || undefined,
        skipClashes: p.skipClashes === "1",
      },
      await clientIp(),
    );
    return done(`Done: ${classes(r.changed)} changed${r.skipped ? `, ${classes(r.skipped)} left as they were because of clashes` : ""}${r.kept ? `, ${classes(r.kept)} kept because attendance was already taken` : ""}. You can undo this from the list below.`);
  } catch (e) {
    return toActionError(e);
  }
}

export async function revertBulkAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("schedule.bulk");
    const r = await revertBulk(await getDb(), scopeOf(u), uuid.parse(obj(fd).bulkId), await clientIp());
    return done(`Undone: ${classes(r.restored)} restored.`);
  } catch (e) {
    return toActionError(e);
  }
}
