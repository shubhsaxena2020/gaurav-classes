import { and, eq, isNull, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import type { DB } from "@/db";
import { users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { clearAccountThrottle } from "./auth-core";
import { UserError } from "@/lib/errors";
import { normalizePhone } from "@/lib/phone";
import { MIN_PASSWORD_LENGTH } from "@/lib/security";

/**
 * Creates the owner account of a real database, or, when a super admin with that mobile number already exists, sets a new
 * password for it (also the way back in after a restore, which carries no password hashes). Never touches other roles.
 */
export async function createOrResetSuperAdmin(db: DB, input: { name: string; phone: string; email?: string; password: string }) {
  const phone = normalizePhone(input.phone);
  if (!phone) throw new UserError("Enter a valid 10-digit mobile number.");
  if (input.password.length < MIN_PASSWORD_LENGTH) throw new UserError(`The password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  const email = input.email?.trim().toLowerCase() || null;
  const passwordHash = await bcrypt.hash(input.password, 12);
  const [existing] = await db.select().from(users).where(and(eq(users.phone, phone), isNull(users.deletedAt)));
  if (existing) {
    if (existing.role !== "super_admin") throw new UserError("That mobile number belongs to an account that is not a super admin. Use another number.");
    await db
      .update(users)
      .set({ passwordHash, active: true, failedLogins: 0, lockedUntil: null, sessionVersion: sql`${users.sessionVersion} + 1`, updatedAt: new Date() })
      .where(eq(users.id, existing.id));
    await clearAccountThrottle(db, existing.id);
    await audit(db, { userId: existing.id, userName: existing.name, action: "auth.bootstrap_reset", entity: "user", entityId: existing.id });
    return { id: existing.id, created: false };
  }
  const name = input.name.trim();
  if (name.length < 2) throw new UserError("Enter the owner's name.");
  if (email) {
    const [clash] = await db.select({ id: users.id }).from(users).where(and(eq(users.email, email), isNull(users.deletedAt)));
    if (clash) throw new UserError("That email is already registered.");
  }
  const [u] = await db.insert(users).values({ role: "super_admin", name, phone, email, passwordHash }).returning({ id: users.id });
  await audit(db, { userId: u.id, userName: name, action: "auth.bootstrap_create", entity: "user", entityId: u.id });
  return { id: u.id, created: true };
}
