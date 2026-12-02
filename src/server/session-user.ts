import { and, eq, isNull } from "drizzle-orm";
import { jwtVerify } from "jose";
import { getDb, isDemoMode } from "@/db";
import { userSessions } from "@/db/schema";
import { audit } from "@/lib/audit";
import { loadAuthedUser, type AuthedUser } from "./auth-core";

/** Session logic with no dependency on next/headers, so both the App Router (cookies()) and Pages Router (req.cookies) can use it. */
export type SessionUser = AuthedUser & { sessionId: string };
export const SESSION_COOKIE = "gc_session";

export function secret() {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 32) {
    if (process.env.NODE_ENV === "production" && process.env.VERCEL) {
      throw new Error("AUTH_SECRET must be set (>= 32 chars) in production");
    }
    return new TextEncoder().encode("dev-only-insecure-secret-change-me-0123456789");
  }
  return new TextEncoder().encode(s);
}


/**
 * The user behind a session token, validated against the DB on every request (active, session version, not revoked).
 * In demo mode the database is per-instance and re-seeded with fixed ids, so the per-session row is not required
 * (another serverless instance would not have it); the user row still is.
 */
export async function userFromToken(token: string | undefined | null): Promise<SessionUser | null> {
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
}

/** Ends one session (used by the plain-form sign-out route; the server action in actions/session.ts does the same). */
export async function revokeSession(u: SessionUser) {
  const db = await getDb();
  await db.update(userSessions).set({ revokedAt: new Date() }).where(eq(userSessions.id, u.sessionId));
  await audit(db, { userId: u.id, userName: u.name, branchId: u.branchIds[0] ?? null, action: "auth.logout", entity: "user", entityId: u.id });
}
