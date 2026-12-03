import { getDb } from "@/db";
import { requireFamily } from "@/lib/family";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { narrow, type Scope } from "@/server/scope";

/**
 * One guard for the R3 screens that serve every role. A student or parent comes back with `family` (resolved through viewerContext: themselves, or the
 * linked child they picked) and no staff scope; staff come back with a branch-narrowed `scope` and no family. Never both, so a page cannot mix the two up.
 */
export async function requireViewer(path: string) {
  const user = await requirePath(path);
  if (user.role === "student" || user.role === "parent") {
    const f = await requireFamily(path);
    return { user, db: f.db, family: { ctx: f.ctx, kids: f.kids, t: f.t, locale: f.locale }, scope: null as Scope | null };
  }
  return { user, db: await getDb(), family: null, scope: narrow(scopeOf(user), await selectedBranchId()) };
}
