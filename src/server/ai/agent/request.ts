import { and, asc, eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { getDb } from "@/db";
import { branches } from "@/db/schema";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { CHILD_COOKIE } from "@/lib/family";
import { limitUser } from "@/lib/rate-limit";
import { branchCond } from "@/server/scope";
import { aiScope } from "./call";

export async function assistantContext() {
  const u = await requirePerm("assistant.use");
  limitUser("assistant", u.id, "assistant messages");
  const db = await getDb();
  const scope = await aiScope(db, scopeOf(u), "assistant");
  const names = await db.select({ name: branches.name }).from(branches)
    .where(and(branchCond(scope, branches.id), eq(branches.active, true))).orderBy(asc(branches.name));
  const child = (await cookies()).get(CHILD_COOKIE)?.value;
  return { db, scope, child, ip: await clientIp(), branchNames: names.map(n => n.name).join(", ") || "none" };
}
