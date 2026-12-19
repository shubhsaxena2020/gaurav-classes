/**
 * Download authorisation (C-03). The audience is the INTERSECTION of the manifest's original audience and the
 * actor's CURRENT rights: account active, ACL membership, not expired, and every object-level `requires` right still held
 * (re-checked against the live database on every download, so revoking a teacher's batch blocks later downloads).
 */
import type { DB } from "@/db";
import { workableBatch } from "@/server/access";
import { makeScope } from "@/server/scope";
import { authorizeEffect, manifestProblems, type ArtifactManifest, type Authority, type AuthorityLoader } from "../core/contract";

export type DenyWhy = "no_authority" | "inactive" | "permission" | "not_in_acl" | "expired" | "not_ready" | "right_revoked" | "bad_manifest" | "not_found";
export type Decision = { ok: true } | { ok: false; why: DenyWhy };

/** Permission needed to touch harness artifacts. `harness.*` keys do not exist yet (WP-06 adds them after r9); assistant.use is the interim gate. */
export const ARTIFACT_PERM = "assistant.use";

/** Does the actor still hold one object-level right? Unknown right kinds DENY (fail closed). */
export async function holdsRight(db: DB, auth: Authority, right: string): Promise<boolean> {
  const [kind, id] = right.split(":", 2);
  if (!id) return false;
  const scope = makeScope({ id: auth.actorId, name: "", role: auth.role, branchIds: auth.branchIds });
  if (kind === "batch") return (await workableBatch(db, scope, id)) !== null;
  if (kind === "branch") return auth.all || auth.branchIds.includes(id);
  return false;
}

export async function decideDownload(db: DB, auth: Authority | null, manifest: ArtifactManifest, status: string, now = Date.now()): Promise<Decision> {
  if (!auth) return { ok: false, why: "no_authority" };
  if (!auth.active) return { ok: false, why: "inactive" };
  if (!authorizeEffect(auth, ARTIFACT_PERM)) return { ok: false, why: "permission" };
  if (status !== "ready") return { ok: false, why: "not_ready" };
  if (Date.parse(manifest.expiresAt) <= now) return { ok: false, why: "expired" };
  if (manifestProblems(manifest, now).length) return { ok: false, why: "bad_manifest" };
  const inAcl = manifest.acl.kind === "actors" ? manifest.acl.actorIds.includes(auth.actorId) : manifest.acl.role === auth.role;
  if (!inAcl) return { ok: false, why: "not_in_acl" };
  for (const r of manifest.requires) if (!(await holdsRight(db, auth, r))) return { ok: false, why: "right_revoked" };
  return { ok: true };
}

/** Default loader over the users table. WP-02 supplies the canonical AuthorityLoader; callers may inject it. */
export const loadAuthorityFromDb = (db: DB): AuthorityLoader => async (actorId) => {
  const { loadAuthedUser } = await import("@/server/auth-core");
  const u = await loadAuthedUser(db, actorId);
  if (!u) return null;
  const scope = makeScope(u);
  return { actorId: u.id, role: u.role, active: true, branchIds: scope.branchIds, all: scope.all, loadedAt: Date.now() };
};
