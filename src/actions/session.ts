"use server";

import { z } from "zod";
import { eq } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { userSessions } from "@/db/schema";
import { attemptLogin } from "@/server/auth-core";
import { audit } from "@/lib/audit";
import { BRANCH_COOKIE, clearSessionCookie, clientIp, createSessionCookie, getUser } from "@/lib/auth";
import { hit, isLimited, resetRateLimit } from "@/lib/rate-limit";
import { homeFor } from "@/lib/permissions";
import { inScope, makeScope } from "@/server/scope";
import type { ActionState } from "@/lib/action";

const LoginSchema = z.object({
  identifier: z.string().trim().min(1, "Enter your mobile number or email").max(120),
  password: z.string().min(1, "Enter your password").max(200),
});

export async function loginAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = LoginSchema.safeParse({ identifier: fd.get("identifier"), password: fd.get("password") });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const { identifier, password } = parsed.data;
  const ip = await clientIp();
  // Only failed attempts count: 20 per IP per 10 min, 10 per identifier per 15 min (the DB lockout is the primary control).
  const ipKey = `login-fail-ip:${ip}`;
  const idKey = `login-fail-id:${identifier.toLowerCase()}`;
  const rlIp = isLimited(ipKey, 20);
  const rlId = isLimited(idKey, 10);
  if (rlIp.limited || rlId.limited) {
    return { error: `Too many failed sign-in attempts. Try again in ${Math.max(rlIp.retryAfterSec, rlId.retryAfterSec)} seconds.`, fields: { identifier } };
  }
  const db = await getDb();
  const res = await attemptLogin(db, { identifier, password, ip });
  if (!res.ok) {
    hit(ipKey, 10 * 60_000);
    hit(idKey, 15 * 60_000);
    return { error: res.error, fields: { identifier } };
  }
  resetRateLimit(idKey);
  const h = await headers();
  await createSessionCookie(res.user, { ip, userAgent: h.get("user-agent") ?? "" });
  await audit(db, { userId: res.user.id, userName: res.user.name, branchId: res.user.branchIds[0] ?? null, action: "auth.login", entity: "user", entityId: res.user.id, ip });
  const next = String(fd.get("next") ?? "");
  redirect(next.startsWith("/") && !next.startsWith("//") ? next : homeFor(res.user.role));
}

export async function logoutAction() {
  const u = await getUser();
  if (u) {
    const db = await getDb();
    await db.update(userSessions).set({ revokedAt: new Date() }).where(eq(userSessions.id, u.sessionId));
    await audit(db, { userId: u.id, userName: u.name, branchId: u.branchIds[0] ?? null, action: "auth.logout", entity: "user", entityId: u.id });
  }
  await clearSessionCookie();
  redirect("/login");
}

/** Header branch switcher: remembers the chosen branch (or "all") if the caller may see it. */
export async function setBranchAction(fd: FormData) {
  const u = await getUser();
  if (!u) redirect("/login");
  const v = String(fd.get("branch") ?? "");
  const jar = await cookies();
  if (v && v !== "all" && inScope(makeScope(u), v)) {
    jar.set(BRANCH_COOKIE, v, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 30 });
  } else {
    jar.delete(BRANCH_COOKIE);
  }
  const back = String(fd.get("back") ?? "/dashboard");
  redirect(back.startsWith("/") && !back.startsWith("//") ? back : "/dashboard");
}

/** Parent screens: remember which child is being shown (only children linked to this parent are accepted when read). */
export async function setChildAction(fd: FormData) {
  const u = await getUser();
  if (!u) redirect("/login");
  const v = String(fd.get("child") ?? "");
  if (/^[0-9a-f-]{36}$/i.test(v)) (await cookies()).set("gc_child", v, { path: "/", maxAge: 60 * 60 * 24 * 30, sameSite: "lax", httpOnly: true });
  const back = String(fd.get("back") ?? "/portal");
  redirect(back.startsWith("/") && !back.startsWith("//") ? back : "/portal");
}
