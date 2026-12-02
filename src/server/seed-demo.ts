import { count, isNull, not, like, and } from "drizzle-orm";
import type { DB } from "@/db";
import { branches, users } from "@/db/schema";
import { seed } from "@/db/seed";
import { UserError } from "@/lib/errors";

const DEMO_EMAIL = "%@demo.gauravclasses.test";

/**
 * Loads the fictional demo data (and the demo logins, password Demo@1234) into a real database, only on request.
 * Idempotent: if the demo data is already there it does nothing. Refuses when any non-demo user exists, or when
 * branches exist without users, so real data is never mixed with demo data.
 */
export async function loadDemoData(db: DB): Promise<"seeded" | "already"> {
  const [{ n: realUsers }] = await db.select({ n: count() }).from(users).where(and(isNull(users.deletedAt), not(like(users.email, DEMO_EMAIL))));
  const [{ n: anyUsers }] = await db.select({ n: count() }).from(users);
  if (realUsers > 0 || (await db.select({ n: count() }).from(users).where(isNull(users.email)))[0].n > 0) {
    throw new UserError("This database has real (non-demo) users. Demo data is not loaded into it.");
  }
  if (anyUsers > 0) return "already";
  const [{ n: b }] = await db.select({ n: count() }).from(branches);
  if (b > 0) throw new UserError("This database already has branches but no users. Demo data is not loaded into it.");
  await seed(db);
  return "seeded";
}
