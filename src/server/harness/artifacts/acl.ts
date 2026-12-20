/**
 * Download authorisation (C-03). The audience is the INTERSECTION of the manifest's original audience (the owner) and the actor's CURRENT
 * rights: harness enabled, account active, ACL membership, not expired, `tests.manage` still held, the batch still active and still
 * assigned to the actor, and the source test unchanged since the file was made (same questions, same status, same publication state).
 * Every call takes the database handle to read through, so the caller can run the whole decision inside one transaction snapshot.
 */
import { harnessEnabled } from "../core/enabled";
import { and, eq, isNull } from "drizzle-orm";
import type { DB } from "@/db";
import { branches, userSessions, users } from "@/db/schema";
import { workableBatch } from "@/server/access";
import { makeScope } from "@/server/scope";
import { authorizeEffect, manifestProblems, type Authority, type AuthorityLoader } from "../core/contract";
import { loadTestProjection, projectionDigest } from "./source";
import type { StoredManifest } from "./stage";

export type DenyWhy = "no_authority" | "inactive" | "disabled" | "permission" | "source_permission" | "not_in_acl" | "expired" | "not_ready" | "right_revoked" | "bad_manifest" | "not_found" | "unavailable" | "session";
export type Decision = { ok: true } | { ok: false; why: DenyWhy };

/** Permission needed to touch harness artifacts. `harness.*` keys do not exist yet (WP-06 adds them after r9); assistant.use is the interim gate. */
export const ARTIFACT_PERM = "assistant.use";
export const SOURCE_PERM = "tests.manage";

/** Same shape the decision loader uses, bound to one database handle (so a transaction reads one snapshot). */
export type AuthorityFor = (db: DB) => AuthorityLoader;

/** Does the actor still hold the batch right? The batch must exist, be active and in an active branch, and be assigned to a teacher. */
export async function holdsRight(db: DB, auth: Authority, right: string): Promise<boolean> {
  const [kind, id] = right.split(":", 2);
  if (kind !== "batch" || !id) return false; // unknown right kinds DENY (fail closed)
  const scope = makeScope({ id: auth.actorId, name: "", role: auth.role, branchIds: auth.branchIds });
  const b = await workableBatch(db, scope, id);
  if (!b || !b.active) return false;
  const [br] = await db.select({ active: branches.active }).from(branches).where(eq(branches.id, b.branchId));
  return !!br?.active;
}

/**
 * Feature gate. Default: OFF; on only when HARNESS_ENABLED=1 (the harness is dormant in production). WP-02 injects the DB-backed emergency gate at integration:
 * `(db) => gateEngaged(db, true).then((e) => !e)` (its `for share` read), which is evaluated on the SAME transaction as the release.
 */
export type HarnessEnabled = (db: DB) => boolean | Promise<boolean>;
export const envHarnessEnabled: HarnessEnabled = () => harnessEnabled();

/** The session that made this request is still live (not revoked, same session version). Read on the release transaction. */
export async function sessionStillValid(db: DB, s: { id: string; userId: string; version: number }): Promise<boolean> {
  const [r] = await db
    .select({ v: users.sessionVersion })
    .from(userSessions)
    .innerJoin(users, eq(users.id, userSessions.userId))
    .where(and(eq(userSessions.id, s.id), eq(userSessions.userId, s.userId), isNull(userSessions.revokedAt)));
  return !!r && r.v === s.version;
}

export async function decideDownload(db: DB, auth: Authority | null, manifest: StoredManifest, status: string, now = Date.now(), enabled: HarnessEnabled = envHarnessEnabled): Promise<Decision> {
  if (!(await enabled(db))) return { ok: false, why: "disabled" };
  if (!auth) return { ok: false, why: "no_authority" };
  if (!auth.active) return { ok: false, why: "inactive" };
  if (!authorizeEffect(auth, ARTIFACT_PERM)) return { ok: false, why: "permission" };
  // WP-08 single-student reissues have their own source permission and live rights check (ops/decide.ts); the test checks below never apply to them.
  const ops = manifest.sourceKind === "ops";
  if (!ops && (manifest.sourcePerm !== SOURCE_PERM || !authorizeEffect(auth, SOURCE_PERM))) return { ok: false, why: "source_permission" };
  if (status !== "ready") return { ok: false, why: "not_ready" };
  if (Date.parse(manifest.expiresAt) <= now) return { ok: false, why: "expired" };
  if (manifestProblems(manifest, now).length) return { ok: false, why: "bad_manifest" };
  if (manifest.acl.kind !== "actors" || !manifest.acl.actorIds.includes(auth.actorId)) return { ok: false, why: "not_in_acl" };
  if (ops) return (await import("../ops/decide")).decideOps(db, auth, manifest);
  // The stored manifest is persisted data, not trusted input: it must have exactly the shape staging produces.
  if ((manifest.contentKind !== "paper" && manifest.contentKind !== "key") || manifest.sourceKind !== "test" || !manifest.sourceId) return { ok: false, why: "bad_manifest" };
  if (manifest.requires.length !== 1 || !manifest.requires[0].startsWith("batch:")) return { ok: false, why: "bad_manifest" };
  if (!(await holdsRight(db, auth, manifest.requires[0]))) return { ok: false, why: "right_revoked" };
  // Live source predicate: the test still exists, still belongs to the authorised batch, and is unchanged since this file was made.
  const p = await loadTestProjection(db, manifest.sourceId);
  if (!p || manifest.requires[0] !== "batch:" + p.batchId || projectionDigest(p) !== manifest.sourceStamp) return { ok: false, why: "right_revoked" };
  return { ok: true };
}

/** Default loader over the users table. WP-02 supplies the canonical AuthorityLoader; callers may inject it. */
export const loadAuthorityFromDb: AuthorityFor = (db) => async (actorId) => {
  const { loadAuthedUser } = await import("@/server/auth-core");
  const u = await loadAuthedUser(db, actorId);
  if (!u) return null;
  const scope = makeScope(u);
  return { actorId: u.id, role: u.role, active: true, branchIds: scope.branchIds, all: scope.all, loadedAt: Date.now() };
};
