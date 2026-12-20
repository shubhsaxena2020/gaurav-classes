"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db";
import { requirePerm } from "@/lib/auth";
import { toActionError, formObject } from "@/lib/action";
import { harnessEnabled } from "@/server/harness/core/enabled";
import { dbAuthorityLoader } from "@/server/harness/runtime/authority";
import { createSchedule, deleteSchedule, runDueSchedules, scheduleDeps, setScheduleStatus, type ScheduleAction } from "@/server/harness/schedule/service";

type Reply = { ok?: boolean; error?: string; message?: string };
const off: Reply = { error: "Scheduled tasks are not available in this environment yet." };

/** Create a scheduled task from the form. English labels only; the plan comes from a code-owned template, never from the form. */
export async function createScheduleAction(fd: FormData): Promise<Reply> {
  if (!harnessEnabled()) return off;
  try {
    const u = await requirePerm("assistant.use");
    const v = formObject(fd);
    const rule = v.freq === "weekly" ? { freq: "weekly", weekday: Number(v.weekday) } : v.freq === "monthly" ? { freq: "monthly", day: Number(v.day) } : { freq: "daily" };
    const db = await getDb();
    const r = await createSchedule(db, { loader: dbAuthorityLoader(db) }, u.id, { name: v.name ?? "", template: v.template as never, rule: rule as never });
    if (!r.ok) return { error: r.error };
    revalidatePath("/harness/schedules");
    return { ok: true, message: "Scheduled. It will first run on the next matching day." };
  } catch (e) {
    return toActionError(e);
  }
}

async function change(fd: FormData, action: ScheduleAction | "delete"): Promise<Reply> {
  if (!harnessEnabled()) return off;
  try {
    const u = await requirePerm("assistant.use");
    const db = await getDb();
    const id = String(fd.get("id") ?? "");
    const loader = dbAuthorityLoader(db);
    const r = action === "delete" ? await deleteSchedule(db, { loader }, u.id, id) : await setScheduleStatus(db, { loader }, u.id, id, action);
    revalidatePath("/harness/schedules");
    return r.ok ? { ok: true } : { error: "Not found." };
  } catch (e) {
    return toActionError(e);
  }
}
export const pauseScheduleAction = (fd: FormData) => change(fd, "pause");
export const resumeScheduleAction = (fd: FormData) => change(fd, "resume");
export const disableScheduleAction = (fd: FormData) => change(fd, "disable");
export const deleteScheduleAction = (fd: FormData) => change(fd, "delete");

/** "Run what is due now": the same code as the daily tick, for this person's own schedules only. */
export async function runDueNowAction(): Promise<Reply> {
  if (!harnessEnabled()) return off;
  try {
    const u = await requirePerm("assistant.use");
    const db = await getDb();
    const r = await runDueSchedules(db, scheduleDeps(dbAuthorityLoader(db)), { ownerId: u.id, budgetMs: 40_000 });
    revalidatePath("/harness/schedules");
    if (r.gated) return { error: "The emergency stop is on, so nothing can run right now." };
    return { ok: true, message: r.fired || r.settled ? `Started ${r.fired}, finished ${r.settled}.` : "Nothing is due right now." };
  } catch (e) {
    return toActionError(e);
  }
}
