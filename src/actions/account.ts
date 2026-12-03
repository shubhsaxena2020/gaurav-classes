"use server";

import { headers } from "next/headers";
import { getDb } from "@/db";
import { clientIp, createSessionCookie, requirePerm } from "@/lib/auth";
import { limitUser } from "@/lib/rate-limit";
import { toActionError, type ActionState } from "@/lib/action";
import { UserError } from "@/lib/errors";
import { loadAuthedUser } from "@/server/auth-core";
import { changeOwnPassword } from "@/server/account";

export async function changePasswordAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("account.manage");
    limitUser("credentials", u.id, "password changes");
    const next = String(fd.get("next") ?? "");
    if (next !== String(fd.get("confirm") ?? "")) throw new UserError("The two new passwords do not match.");
    const db = await getDb();
    await changeOwnPassword(db, u.id, String(fd.get("current") ?? ""), next, await clientIp());
    // The change signed every session out; give this browser a fresh one so the person stays signed in here.
    const fresh = await loadAuthedUser(db, u.id);
    if (fresh) await createSessionCookie(fresh, { ip: await clientIp(), userAgent: (await headers()).get("user-agent") ?? "" });
    return { ok: true, message: "Password changed. Other devices were signed out." };
  } catch (e) {
    return toActionError(e);
  }
}
