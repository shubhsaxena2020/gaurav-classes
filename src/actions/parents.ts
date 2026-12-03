"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { toActionError, type ActionState } from "@/lib/action";
import { limitUser } from "@/lib/rate-limit";
import { linkParent, unlinkParent } from "@/server/parents";

const uuid = z.string().uuid();

export async function linkParentAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("students.manage");
    limitUser("credentials", u.id, "login changes");
    const studentId = uuid.parse(fd.get("studentId"));
    const res = await linkParent(await getDb(), scopeOf(u), studentId, { name: String(fd.get("name") ?? ""), phone: String(fd.get("phone") ?? ""), password: String(fd.get("password") ?? "") }, await clientIp());
    revalidatePath(`/students/${studentId}`);
    return { ok: true, message: res.created ? "Parent login created and linked." : "Linked to the existing parent login." };
  } catch (e) {
    return toActionError(e);
  }
}

export async function unlinkParentAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("students.manage");
    const studentId = uuid.parse(fd.get("studentId"));
    await unlinkParent(await getDb(), scopeOf(u), studentId, String(fd.get("parentUserId")), await clientIp());
    revalidatePath(`/students/${studentId}`);
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}
