import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { SignJWT, jwtVerify } from "jose";
import { and, eq, isNull } from "drizzle-orm";
import { getDb, isDemoMode } from "@/db";
import { userSessions } from "@/db/schema";
import { AuthzError } from "./errors";
import { SESSION_HOURS } from "./security";
import { can, canAccessPath, homeFor, type Permission } from "./permissions";
import { loadAuthedUser, type AuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";

export const SESSION_COOKIE = "gc_session";
export const BRANCH_COOKIE = "gc_branch";
export { AuthzError };

function secret() {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 32) {
    if (process.env.NODE_ENV === "production" && process.env.VERCEL) {
      throw new Error("AUTH_SECRET must be set (>= 32 chars) in production");
    }
    return new TextEncoder().encode("dev-only-insecure-secret-change-me-0123456789");
  }
  return new TextEncoder().encode(s);
}

export type SessionUser = AuthedUser & { sessionId: string };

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
 * Current user, validated against the DB on every request (active, session version, not revoked).
 * In demo mode the database is per-instance and re-seeded with fixed ids, so the per-session row
 * is not required (another serverless instance would not have it); the user row still is.
 */
export const getUser = cache(async (): Promise<SessionUser | null> => {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret(), { algorithms: ["HS256"] });
    const sid = typeof payload.sid === "string" ? payload.sid : "";
    if (!payload.sub || !sid) return null;
    const db = await getDb();
    if (!isDemoMode()) {
      const [s] = await db
        .select({ id: userSessions.id })
        .from(userSessions)
        .where(and(eq(userSessions.id, sid), eq(userSessions.userId, payload.sub), isNull(userSessions.revokedAt)))
        .limit(1);
      if (!s) return null;
    }
    const u = await loadAuthedUser(db, payload.sub);
    if (!u || u.sessionVersion !== payload.v) return null;
    return { ...u, sessionId: sid };
  } catch {
    return null;
  }
});

/** For pages: redirect to login when signed out, to /forbidden when the role lacks the permission. */
export async function requirePage(perm?: Permission): Promise<SessionUser> {
  const u = await getUser();
  if (!u) redirect("/login");
  if (perm && !can(u.role, perm)) redirect("/forbidden");
  return u;
}

/** Path-based guard using the same ROUTE_RULES table the tests exercise. */
export async function requirePath(pathname: string): Promise<SessionUser> {
  const u = await getUser();
  if (!u) redirect("/login");
  if (!canAccessPath(u.role, pathname)) redirect(can(u.role, "dashboard.view") ? "/forbidden" : homeFor(u.role));
  return u;
}

/** For server actions and route handlers: throws AuthzError instead of redirecting. */
export async function requirePerm(perm: Permission): Promise<SessionUser> {
  const u = await getUser();
  if (!u) throw new AuthzError("Your session has expired. Please sign in again.");
  if (!can(u.role, perm)) throw new AuthzError();
  return u;
}

export const scopeOf = (u: SessionUser): Scope => makeScope(u);

export async function selectedBranchId(): Promise<string | null> {
  const v = (await cookies()).get(BRANCH_COOKIE)?.value;
  return v && /^[0-9a-f-]{36}$/i.test(v) ? v : null;
}

export async function clientIp(): Promise<string> {
  const h = await headers();
  return (h.get("x-forwarded-for")?.split(",")[0] ?? h.get("x-real-ip") ?? "unknown").trim();
}
