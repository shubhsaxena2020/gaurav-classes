"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { AuthzError, UserError } from "@/lib/errors";
import { addUnit, markCovered, removeUnit, setTargetDate, unmarkCovered } from "@/server/syllabus";

const str = (fd: FormData, k: string) => (typeof fd.get(k) === "string" ? (fd.get(k) as string) : "");

/** Plain forms: an expected refusal goes back to the plan page as a message in the query string, never as an error page. */
async function run(fd: FormData, fn: (scope: ReturnType<typeof scopeOf>, ip: string) => Promise<void>) {
  const u = await requirePerm("syllabus.manage");
  const batchId = str(fd, "batchId");
  const back = /^[0-9a-f-]{36}$/i.test(batchId) ? `/syllabus/${batchId}` : "/syllabus";
  try {
    await fn(scopeOf(u), await clientIp());
  } catch (e) {
    if (e instanceof UserError || e instanceof AuthzError) redirect(`${back}?error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  revalidatePath("/syllabus");
  revalidatePath(back);
  redirect(back);
}

export async function addUnitAction(fd: FormData) {
  await run(fd, async (scope, ip) => void (await addUnit(await getDb(), scope, { batchId: str(fd, "batchId"), subject: str(fd, "subject"), title: str(fd, "title"), targetDate: str(fd, "targetDate") }, ip)));
}
export async function coverUnitAction(fd: FormData) {
  await run(fd, async (scope, ip) => void (await markCovered(await getDb(), scope, str(fd, "id"), str(fd, "occurrenceId") || null, ip)));
}
export async function uncoverUnitAction(fd: FormData) {
  await run(fd, async (scope, ip) => void (await unmarkCovered(await getDb(), scope, str(fd, "id"), ip)));
}
export async function removeUnitAction(fd: FormData) {
  await run(fd, async (scope, ip) => void (await removeUnit(await getDb(), scope, str(fd, "id"), ip)));
}
export async function retargetUnitAction(fd: FormData) {
  await run(fd, async (scope, ip) => setTargetDate(await getDb(), scope, str(fd, "id"), str(fd, "targetDate"), ip));
}
