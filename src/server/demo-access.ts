import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { jwtVerify, SignJWT } from "jose";
import type { DB } from "@/db";
import { authThrottle } from "@/db/schema";
import { AuthzError, UserError } from "@/lib/errors";
import { secret } from "./session-secret";

export const DEMO_PASSWORD = "Demo@1234";
export const DEMO_COOKIE = "gc_demo";
export const pilotEnabled = () => process.env.DEMO_PILOT === "1" && !!process.env.DEMO_CODE?.trim();
export const demoCookieOptions = {
  httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 7 * 86400,
} as const;

// A separate signing key invalidates remembered access when the code changes.
const key = () => createHmac("sha256", secret()).update("gc_demo:" + process.env.DEMO_CODE).digest();
const digest = (value: string) => createHash("sha256").update(value).digest();

export async function unlockPilot(db: DB, ip: string, code: string) {
  if (!pilotEnabled()) throw new AuthzError();
  // Reserve the attempt atomically, including across concurrent server instances.
  const expired = sql`${authThrottle.windowStart} <= now() - interval '10 minutes'`;
  const [row] = await db.insert(authThrottle).values({ key: "pilot:" + ip, failures: 1 })
    .onConflictDoUpdate({ target: authThrottle.key, set: {
      failures: sql`case when ${expired} then 1 else ${authThrottle.failures} + 1 end`,
      windowStart: sql`case when ${expired} then now() else ${authThrottle.windowStart} end`,
    } }).returning();
  if (row.failures > 5) throw new UserError("Too many attempts. Try again in ten minutes.");
  if (!timingSafeEqual(digest(code), digest(process.env.DEMO_CODE!))) throw new UserError("Incorrect access code.");
  // Only wrong codes count: a whole room opening the demo on one Wi-Fi must not lock itself out.
  await db.delete(authThrottle).where(eq(authThrottle.key, "pilot:" + ip));
  return new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setAudience(DEMO_COOKIE)
    .setIssuedAt().setExpirationTime("7d").sign(key());
}

export async function hasPilotAccess(token?: string) {
  if (!pilotEnabled() || !token) return false;
  try {
    await jwtVerify(token, key(), { algorithms: ["HS256"], audience: DEMO_COOKIE, requiredClaims: ["exp"] });
    return true;
  } catch {
    return false;
  }
}
