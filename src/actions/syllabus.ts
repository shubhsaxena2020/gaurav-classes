"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/lib/action";
import { getDb } from "@/db";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { AuthzError, UserError } from "@/lib/errors";
import { addUnit, markCovered, removeUnit, setTargetDate, unmarkCovered } from "@/server/syllabus";

const str = (fd: FormData, k: string) => (typeof fd.get(k) === "string" ? (fd.get(k) as string) : "");

/** An expected refusal comes back as { error } (the form shows it as a toast); success revalidates the plan. */
async function run(fd: FormData, fn: (scope: ReturnType<typeof scopeOf>, ip: string) => Promise<void>, message: string): Promise<ActionState> {
  const u = await requirePerm("syllabus.manage");
  const batchId = str(fd, "batchId");
  const back = /^[0-9a-f-]{36}$/i.test(batchId) ? `/syllabus/${batchId}` : "/syllabus";
  try {
    await fn(scopeOf(u), await clientIp());
  } catch (e) {
    if (e instanceof UserError || e instanceof AuthzError) return { error: e.message };
    throw e;
  }
  revalidatePath("/syllabus");
  revalidatePath(back);
  return { ok: true, message };
}

export async function addUnitAction(fd: FormData) {
  return run(fd, async (scope, ip) => void (await addUnit(await getDb(), scope, { batchId: str(fd, "batchId"), subject: str(fd, "subject"), title: str(fd, "title"), targetDate: str(fd, "targetDate") }, ip)), "Unit added");
}
export async function coverUnitAction(fd: FormData) {
  return run(fd, async (scope, ip) => void (await markCovered(await getDb(), scope, str(fd, "id"), str(fd, "occurrenceId") || null, ip)), "Marked as covered");
}
export async function uncoverUnitAction(fd: FormData) {
  return run(fd, async (scope, ip) => void (await unmarkCovered(await getDb(), scope, str(fd, "id"), ip)), "Marked as not covered");
}
export async function removeUnitAction(fd: FormData) {
  return run(fd, async (scope, ip) => void (await removeUnit(await getDb(), scope, str(fd, "id"), ip)), "Unit removed");
}
export async function retargetUnitAction(fd: FormData) {
  return run(fd, async (scope, ip) => setTargetDate(await getDb(), scope, str(fd, "id"), str(fd, "targetDate"), ip), "Target date saved");
}
