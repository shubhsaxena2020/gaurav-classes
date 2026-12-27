import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { SignJWT } from "jose";
import { getDb } from "@/db";
import { userSessions } from "@/db/schema";
import { AuthzError } from "./errors";
import { limitUser } from "./rate-limit";
import { SESSION_HOURS } from "./security";
import { can, canAccessPath, homeFor, type Permission } from "./permissions";
import type { AuthedUser } from "@/server/auth-core";
import { SESSION_COOKIE, secret, userFromToken, type SessionUser } from "@/server/session-user";
import { makeScope, type Scope } from "@/server/scope";

export { SESSION_COOKIE };
/** The old header branch switcher cookie; no longer set, only cleared at sign-out so a stale one does not linger. */
export const BRANCH_COOKIE = "gc_branch";
export { AuthzError };
export type { SessionUser };


export async function createSessionCookie(u: AuthedUser, meta: { ip?: string; userAgent?: string } = {}) {
  const db = await getDb();
  const [row] = await db
    .insert(userSessions)
    .values({ userId: u.id, ip: (meta.ip ?? "").slice(0, 64), userAgent: (meta.userAgent ?? "").slice(0, 200) })
    .returning({ id: userSessions.id });
  const token = await new SignJWT({ role: u.role, v: u.sessionVersion, sid: row.id })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(u.id)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_HOURS}h`)
    .sign(secret());
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: SESSION_HOURS * 3600 });
  return row.id;
}

export async function clearSessionCookie() {
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
  jar.delete(BRANCH_COOKIE);
}

/**
 * Current user, validated against the DB on every request (see userFromToken).
 */
export const getUser = cache(async (): Promise<SessionUser | null> => userFromToken((await cookies()).get(SESSION_COOKIE)?.value));

/** For pages: redirect to login when signed out, to /forbidden when the role lacks the permission. */
export async function requirePage(perm?: Permission): Promise<SessionUser> {
  const u = await getUser();
  if (!u) return signIn();
  if (perm && !can(u.role, perm)) redirect("/forbidden");
  return u;
}

async function signIn(): Promise<never> {
  const path = (await headers()).get("x-class-return");
  redirect(path && /^\/classes\/[\da-f-]{36}$/i.test(path) ? "/login?next=" + encodeURIComponent(path) : "/login");
}

/** Path-based guard using the same ROUTE_RULES table the tests exercise. */
export async function requirePath(pathname: string): Promise<SessionUser> {
  const u = await getUser();
  if (!u) return signIn();
  if (!canAccessPath(u.role, pathname)) redirect(can(u.role, "dashboard.view") ? "/forbidden" : homeFor(u.role));
  return u;
}

/** For server actions and route handlers: throws AuthzError instead of redirecting. */
export async function requirePerm(perm: Permission): Promise<SessionUser> {
  const u = await getUser();
  if (!u) throw new AuthzError("Your session has expired. Please sign in again.");
  if (!can(u.role, perm)) throw new AuthzError();
  limitUser("actions", u.id);
  return u;
}

export const scopeOf = (u: SessionUser): Scope => makeScope(u);

export async function clientIp(): Promise<string> {
  const h = await headers();
  return (h.get("x-forwarded-for")?.split(",")[0] ?? h.get("x-real-ip") ?? "unknown").trim();
}
