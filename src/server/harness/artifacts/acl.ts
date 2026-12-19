/**
 * Download authorisation (C-03). The audience is the INTERSECTION of the manifest's original audience and the actor's CURRENT rights:
 * harness enabled, account active, ACL membership, not expired, the SOURCE permission still held by the current role, and every
 * object-level `requires` right still held against the live database (so a role downgrade, a reassignment or a revoked batch blocks
 * later downloads).
 */
import type { DB } from "@/db";
import { workableBatch } from "@/server/access";
import { makeScope } from "@/server/scope";
import { authorizeEffect, manifestProblems, type Authority, type AuthorityLoader } from "../core/contract";
import { eq } from "drizzle-orm";
import { branches } from "@/db/schema";
import { loadTestProjection, projectionDigest } from "./source";
import { CONTENT_KINDS, isSourcePerm } from "./source-perms";
import type { StoredManifest } from "./stage";

export type DenyWhy = "no_authority" | "inactive" | "disabled" | "permission" | "source_permission" | "not_in_acl" | "expired" | "not_ready" | "right_revoked" | "bad_manifest" | "not_found" | "unavailable";
export type Decision = { ok: true } | { ok: false; why: DenyWhy };

/** Permission needed to touch harness artifacts. `harness.*` keys do not exist yet (WP-06 adds them after r9); assistant.use is the interim gate. */
export const ARTIFACT_PERM = "assistant.use";

/** Does the actor still hold one object-level right? Unknown right kinds DENY (fail closed). */
export async function holdsRight(db: DB, auth: Authority, right: string): Promise<boolean> {
  const [kind, id] = right.split(":", 2);
  if (!id) return false;
  const scope = makeScope({ id: auth.actorId, name: "", role: auth.role, branchIds: auth.branchIds });
  if (kind === "batch") return (await workableBatch(db, scope, id)) !== null;
  if (kind === "branch") {
    if (!(auth.all || auth.branchIds.includes(id))) return false;
    const [b] = await db.select({ active: branches.active }).from(branches).where(eq(branches.id, id));
    return !!b?.active;
  }
  return false;
}

/** Feature gate. Default: on unless HARNESS_ENABLED=0. WP-02 injects the DB-backed flag/emergency gate (contract change request). */
export type HarnessEnabled = () => boolean | Promise<boolean>;
export const envHarnessEnabled: HarnessEnabled = () => process.env.HARNESS_ENABLED !== "0";

export async function decideDownload(db: DB, auth: Authority | null, manifest: StoredManifest, status: string, now = Date.now(), enabled: HarnessEnabled = envHarnessEnabled): Promise<Decision> {
  if (!(await enabled())) return { ok: false, why: "disabled" };
  if (!auth) return { ok: false, why: "no_authority" };
  if (!auth.active) return { ok: false, why: "inactive" };
  if (!authorizeEffect(auth, ARTIFACT_PERM)) return { ok: false, why: "permission" };
  if (!manifest.sourcePerm || !authorizeEffect(auth, manifest.sourcePerm)) return { ok: false, why: "source_permission" };
  if (status !== "ready") return { ok: false, why: "not_ready" };
  if (Date.parse(manifest.expiresAt) <= now) return { ok: false, why: "expired" };
  if (manifestProblems(manifest, now).length) return { ok: false, why: "bad_manifest" };
  const inAcl = manifest.acl.kind === "actors" ? manifest.acl.actorIds.includes(auth.actorId) : manifest.acl.role === auth.role;
  if (!inAcl) return { ok: false, why: "not_in_acl" };
  if (manifest.requires.length === 0) return { ok: false, why: "bad_manifest" }; // every artifact names its source objects
  // The stored manifest is validated against the same rules staging applied (it is persisted data, not trusted input).
  if (!isSourcePerm(manifest.sourcePerm) || !(CONTENT_KINDS as readonly string[]).includes(manifest.contentKind)) return { ok: false, why: "bad_manifest" };
  if (manifest.contentKind !== "report" && (manifest.sourcePerm !== "tests.manage" || manifest.sourceKind !== "test" || !manifest.requires.some((r) => r.startsWith("batch:")))) return { ok: false, why: "bad_manifest" };
  for (const r of manifest.requires) if (!(await holdsRight(db, auth, r))) return { ok: false, why: "right_revoked" };
  if (manifest.sourceKind === "test") {
    // Live source predicate: the test still exists, still belongs to the authorised batch, and has not been revised since this file was made.
    const p = manifest.sourceId ? await loadTestProjection(db, manifest.sourceId) : null;
    if (!p || !manifest.requires.includes("batch:" + p.batchId) || projectionDigest(p.spec) !== manifest.sourceStamp) return { ok: false, why: "right_revoked" };
  }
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
