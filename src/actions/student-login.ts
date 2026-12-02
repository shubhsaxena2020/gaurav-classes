"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { toActionError, type ActionState } from "@/lib/action";
import { limitUser } from "@/lib/rate-limit";
import { issueStudentLogin, resetStudentPassword } from "@/server/student-login";

const uuid = z.string().uuid();

export async function issueStudentLoginAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("students.manage");
    limitUser("credentials", u.id, "login changes");
    const studentId = uuid.parse(fd.get("studentId"));
    const res = await issueStudentLogin(await getDb(), scopeOf(u), studentId, String(fd.get("password") ?? ""), await clientIp());
    revalidatePath(`/students/${studentId}`);
    return { ok: true, message: `Login created. The student signs in with ${res.phone} and the password you set.` };
  } catch (e) {
    return toActionError(e);
  }
}

export async function resetStudentPasswordAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("students.manage");
    limitUser("credentials", u.id, "login changes");
    const studentId = uuid.parse(fd.get("studentId"));
    await resetStudentPassword(await getDb(), scopeOf(u), studentId, String(fd.get("password") ?? ""), await clientIp());
    revalidatePath(`/students/${studentId}`);
    return { ok: true, message: "Password updated. The student was signed out everywhere." };
  } catch (e) {
    return toActionError(e);
  }
}
