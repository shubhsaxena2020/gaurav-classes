"use server";

import { z } from "zod";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { audit } from "@/lib/audit";
import { clientIp, createSessionCookie, getUser } from "@/lib/auth";
import { AuthzError, toActionError, type ActionState } from "@/lib/action";
import { homeFor, ROLES } from "@/lib/permissions";
import { pilotEnabled, pilotLogin, pilotStep } from "@/server/demo-pilot";
import { DEMO_COOKIE, demoCookieOptions, unlockPilot } from "@/server/demo-access";

export async function enterDemo(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    if (!pilotEnabled()) throw new AuthzError();
    const code = z.string().min(1).parse(fd.get("code"));
    const token = await unlockPilot(await getDb(), await clientIp(), code);
    (await cookies()).set(DEMO_COOKIE, token, demoCookieOptions);
    redirect("/demo");
  } catch (e) {
    return toActionError(e);
  }
}

export async function signInDemo(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    if (!pilotEnabled()) throw new AuthzError();
    const role = z.enum(ROLES).parse(fd.get("role"));
    const ip = await clientIp();
    const db = await getDb();
    const user = await pilotLogin(db, role, ip, (await cookies()).get(DEMO_COOKIE)?.value);
    await createSessionCookie(user, { ip, userAgent: (await headers()).get("user-agent") ?? "" });
    await audit(db, { userId: user.id, userName: user.name, branchId: user.branchIds[0] ?? null, action: "auth.login", entity: "user", entityId: user.id, ip, details: { pilot: true } });
    redirect(role === "super_admin" ? "/demo" : homeFor(role));
  } catch (e) {
    return toActionError(e);
  }
}

export async function runDemoStep(step: number, run: string): Promise<ActionState> {
  try {
    if (!pilotEnabled()) throw new AuthzError();
    const message = await pilotStep(await getDb(), await getUser(), z.number().int().min(-1).max(5).parse(step), z.uuid().parse(run), await clientIp(), (await cookies()).get(DEMO_COOKIE)?.value);
    return { ok: true, message };
  } catch (e) {
    return toActionError(e);
  }
}
