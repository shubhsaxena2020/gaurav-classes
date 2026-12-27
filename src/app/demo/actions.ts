"use server";

import { z } from "zod";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { audit } from "@/lib/audit";
import { clientIp, createSessionCookie, getUser } from "@/lib/auth";
import { AuthzError, toActionError, type ActionState } from "@/lib/action";
import { homeFor, ROLES } from "@/lib/permissions";
import { pilotEnabled, pilotLogin, pilotStep } from "@/server/demo-pilot";

export async function signInDemo(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    if (!pilotEnabled()) throw new AuthzError();
    const role = z.enum(ROLES).parse(fd.get("role"));
    const ip = await clientIp();
    const db = await getDb();
    const user = await pilotLogin(db, role, ip);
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
    const message = await pilotStep(await getDb(), await getUser(), z.number().int().min(0).max(3).parse(step), z.uuid().parse(run), await clientIp());
    return { ok: true, message };
  } catch (e) {
    return toActionError(e);
  }
}
