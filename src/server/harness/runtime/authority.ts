/**
 * Authority is re-loaded at every claim, step, effect, paid call, resume and poll (C-03). Nothing here caches a scope.
 * `assistant.use` is the existing permission that gates the assistant; harness.* keys deny until WP-06 adds them.
 */
import type { DB } from "@/db";
import { loadAuthedUser } from "@/server/auth-core";
import { authorizeEffect, type Authority, type AuthorityLoader } from "../core/contract";

export const RUN_PERM = "assistant.use";

/** Production loader over the DB: a missing, disabled or deleted account yields null (denied). */
export function dbAuthorityLoader(db: DB): AuthorityLoader {
  return async (actorId) => {
    const u = await loadAuthedUser(db, actorId);
    if (!u) return null;
    return { actorId: u.id, role: u.role, active: true, branchIds: u.branchIds, all: u.role === "super_admin", loadedAt: Date.now() };
  };
}

/** Fresh authority, or null when the actor may not run harness work right now. A throwing loader is a denial, never a pass. */
export async function authorise(loader: AuthorityLoader, actorId: string, perm = RUN_PERM): Promise<Authority | null> {
  try {
    const a = await loader(actorId);
    return a && a.actorId === actorId && authorizeEffect(a, perm) ? a : null;
  } catch {
    return null;
  }
}
