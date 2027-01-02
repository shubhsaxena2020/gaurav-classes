import { eq } from "drizzle-orm";
import { jwtVerify } from "jose";
import { getDb, isDemoMode } from "@/db";
import { userSessions } from "@/db/schema";
import { audit } from "@/lib/audit";
import { loadAuthedUser, type AuthedUser } from "./auth-core";
import { cancelAllPending } from "./ai/agent/lifecycle";
import { secret } from "./session-secret";

/** Session logic with no dependency on next/headers, so both the App Router (cookies()) and Pages Router (req.cookies) can use it. */
export type SessionUser = AuthedUser & { sessionId: string };
export const SESSION_COOKIE = "gc_session";

export { secret };

/**
 * The user behind a session token, validated against the DB on every request (active, session version, not revoked).
 * In demo mode the database is per-instance and re-seeded with fixed ids, so the per-session row is not required
 * (another serverless instance would not have it); the user row still is.
 */
export async function userFromToken(token: string | undefined | null): Promise<SessionUser | null> {
  if (!token) return null;
  let payload: Awaited<ReturnType<typeof jwtVerify>>["payload"];
  try {
    ({ payload } = await jwtVerify(token, secret(), { algorithms: ["HS256"] }));
  } catch {
    return null; // forged, expired or malformed token: simply not signed in
  }
  const sid = typeof payload.sid === "string" ? payload.sid : "";
  if (!payload.sub || !sid) return null;
  // A database failure is NOT a sign-out: it propagates (error page, retry) instead of bouncing the user to the login screen.
  const db = await getDb();
  const u = await loadAuthedUser(db, payload.sub, isDemoMode() ? undefined : sid);
  if (!u || u.sessionVersion !== payload.v) return null;
  return { ...u, sessionId: sid };
}

/** Ends one session (used by the plain-form sign-out route; the server action in actions/session.ts does the same). */
export async function revokeSession(u: SessionUser) {
  const db = await getDb();
  await db.update(userSessions).set({ revokedAt: new Date() }).where(eq(userSessions.id, u.sessionId));
  await cancelAllPending(db, u.id);
  await audit(db, { userId: u.id, userName: u.name, branchId: u.branchIds[0] ?? null, action: "auth.logout", entity: "user", entityId: u.id });
}
