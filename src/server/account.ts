import { eq, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import type { DB } from "@/db";
import { users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { UserError } from "@/lib/errors";
import { MIN_PASSWORD_LENGTH } from "@/lib/security";

/** A person changes their own password. The current one must match; every other session is signed out (the caller re-issues its own). */
export async function changeOwnPassword(db: DB, userId: string, current: string, next: string, ip = ""): Promise<void> {
  const u = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!u) throw new UserError("Account not found.");
  if (!(await bcrypt.compare(current, u.passwordHash))) throw new UserError("Your current password is not right.");
  if (next.length < MIN_PASSWORD_LENGTH) throw new UserError(`The new password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  if (next === current) throw new UserError("Choose a password different from the current one.");
  await db.update(users).set({ passwordHash: await bcrypt.hash(next, 10), sessionVersion: sql`${users.sessionVersion} + 1`, updatedAt: new Date() }).where(eq(users.id, userId));
  await audit(db, { userId: u.id, userName: u.name, branchId: null, action: "auth.password_change", entity: "user", entityId: u.id, ip });
}
