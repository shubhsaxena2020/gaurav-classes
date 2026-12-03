import { and, eq, isNull, or } from "drizzle-orm";
import bcrypt from "bcryptjs";
import type { DB } from "@/db";
import { userBranches, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { normalizePhone } from "@/lib/phone";
import { LOCKOUT_MINUTES, LOCKOUT_THRESHOLD } from "@/lib/security";
import type { Role } from "@/lib/permissions";

export type AuthedUser = {
  id: string;
  name: string;
  role: Role;
  phone: string;
  email: string | null;
  sessionVersion: number;
  branchIds: string[];
};

export type LoginResult = { ok: true; user: AuthedUser } | { ok: false; error: string; locked?: boolean };

// Unknown identifiers take as long as wrong passwords (no user-enumeration timing signal).
let dummyHash: string | null = null;
const getDummyHash = () => (dummyHash ??= bcrypt.hashSync("not-a-real-password", 10));

export async function loadAuthedUser(db: DB, userId: string): Promise<AuthedUser | null> {
  // Both reads need only the id, so they go out together: one database round trip fewer on every request.
  const [u, rows] = await Promise.all([
    db.query.users.findFirst({ where: and(eq(users.id, userId), isNull(users.deletedAt)) }),
    db.select({ b: userBranches.branchId }).from(userBranches).where(eq(userBranches.userId, userId)),
  ]);
  if (!u || !u.active) return null;
  return { id: u.id, name: u.name, role: u.role, phone: u.phone, email: u.email, sessionVersion: u.sessionVersion, branchIds: rows.map((r) => r.b) };
}

/** Password check + DB-backed lockout. Rate limiting by IP lives in the action layer. */
export async function attemptLogin(db: DB, input: { identifier: string; password: string; ip?: string }): Promise<LoginResult> {
  const id = input.identifier.trim();
  const phone = normalizePhone(id);
  const email = id.includes("@") ? id.toLowerCase() : null;
  if (!phone && !email) return { ok: false, error: "Enter your 10-digit mobile number or email." };
  const where = phone && email ? or(eq(users.phone, phone), eq(users.email, email)) : phone ? eq(users.phone, phone) : eq(users.email, email!);
  const u = await db.query.users.findFirst({ where: and(where, isNull(users.deletedAt)) });
  const ok = await bcrypt.compare(input.password, u?.passwordHash ?? getDummyHash());
  const ip = input.ip ?? "";
  if (u?.lockedUntil && u.lockedUntil.getTime() > Date.now()) {
    await audit(db, { action: "auth.login_locked", entity: "user", entityId: u.id, ip });
    return { ok: false, locked: true, error: "This account is temporarily locked after repeated failed sign-ins. Try again later or ask an admin to unlock it." };
  }
  if (!u || !ok || !u.active) {
    if (u) {
      const fails = u.failedLogins + 1;
      const lock = fails >= LOCKOUT_THRESHOLD;
      await db
        .update(users)
        .set(lock ? { failedLogins: 0, lockedUntil: new Date(Date.now() + LOCKOUT_MINUTES * 60_000) } : { failedLogins: fails })
        .where(eq(users.id, u.id));
      if (lock) await audit(db, { action: "auth.account_locked", entity: "user", entityId: u.id, ip, details: { minutes: LOCKOUT_MINUTES } });
    }
    await audit(db, { action: "auth.login_failed", entity: "user", entityId: u?.id ?? "", ip });
    return { ok: false, error: "Incorrect phone/email or password." };
  }
  if (u.failedLogins || u.lockedUntil) await db.update(users).set({ failedLogins: 0, lockedUntil: null }).where(eq(users.id, u.id));
  const authed = await loadAuthedUser(db, u.id);
  if (!authed) return { ok: false, error: "Incorrect phone/email or password." };
  return { ok: true, user: authed };
}
