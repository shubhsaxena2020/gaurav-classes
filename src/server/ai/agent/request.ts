import { cookies } from "next/headers";
import { getDb } from "@/db";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { CHILD_COOKIE } from "@/lib/family";

export async function assistantContext() {
  const u = await requirePerm("assistant.use");
  const [db, jar, ip] = await Promise.all([getDb(), cookies(), clientIp()]);
  return { db, scope: scopeOf(u), child: jar.get(CHILD_COOKIE)?.value, ip };
}
