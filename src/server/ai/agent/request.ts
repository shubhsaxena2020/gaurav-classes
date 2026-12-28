import { cookies } from "next/headers";
import { getDb } from "@/db";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { viewerContext } from "@/server/access";
import { CHILD_COOKIE } from "@/lib/family";

export async function assistantContext() {
  const u = await requirePerm("assistant.use");
  const [db, jar, ip] = await Promise.all([getDb(), cookies(), clientIp()]);
  const child = jar.get(CHILD_COOKIE)?.value;
  const scope = scopeOf(u);
  // Parents have a verified student link instead of a staff branch membership.
  if (u.role === "parent") {
    const student = await viewerContext(db, u, child);
    scope.branchIds = student ? [student.branchId] : [];
    return { db, scope, child: student?.studentId ?? child, ip };
  }
  return { db, scope, child, ip };
}
