/**
 * Staging for WP-08 reissues. Like stageTestDocument: the manifest is built ONLY here, from an id, against freshly loaded authority, and the
 * body is the server projection (projections.ts). The model supplies one id; it never supplies text, an audience or a right.
 */
import type { DB } from "@/db";
import { makeScope } from "@/server/scope";
import { todayIST } from "@/lib/money";
import { authorizeEffect, type Authority } from "../core/contract";
import { ARTIFACT_PERM } from "../artifacts/acl";
import { LIMITS } from "../artifacts/limits";
import { brandStaged, StagingDenied, type StagedManifest, type StoredManifest } from "../artifacts/stage";
import { isOpsKind, OPS_PERM, OPS_SOURCE_KIND, type OpsKind } from "./kinds";
import { loadOpsProjection, specDigest, type OpsProjection } from "./projections";

export type OpsStageArgs = { authority: Authority; issuerName: string; runId: string; purpose: string; kind: OpsKind; sourceId: string; tainted: boolean; ttlHours?: number; now?: Date };

export async function stageOpsDocument(db: DB, a: OpsStageArgs): Promise<{ manifest: StagedManifest; projection: OpsProjection }> {
  // Snapshot the caller-owned inputs before the first await.
  const auth: Authority = { ...a.authority, branchIds: [...a.authority.branchIds] };
  const { runId, kind, sourceId, tainted } = a;
  const now = a.now ?? new Date();
  const purpose = a.purpose.slice(0, 64);
  const ttlHours = a.ttlHours ?? LIMITS.defaultTtlHours;
  if (!isOpsKind(kind)) throw new StagingDenied("document kind is not allowed");
  if (!auth.active) throw new StagingDenied("author is not active");
  if (!authorizeEffect(auth, ARTIFACT_PERM)) throw new StagingDenied("author may not use artifacts");
  if (!authorizeEffect(auth, OPS_PERM[kind])) throw new StagingDenied(`author lacks ${OPS_PERM[kind]}`);
  const scope = makeScope({ id: auth.actorId, name: a.issuerName, role: auth.role, branchIds: auth.branchIds });
  const projection = await loadOpsProjection(db, scope, kind, sourceId, { name: a.issuerName, on: todayIST(now) });
  if (!projection) throw new StagingDenied("that record was not found or is outside your access");
  const m: StoredManifest = {
    artifactId: "art_00000000-0000-4000-8000-000000000000", // replaced with the real id at save
    ownerActorId: auth.actorId,
    runId,
    purpose,
    // Student and fee records: private. A reissue is never role-wide and never shared.
    sensitivity: "D2",
    acl: Object.freeze({ kind: "actors" as const, actorIds: Object.freeze([auth.actorId]) as unknown as string[] }),
    tainted,
    requires: Object.freeze([`student:${projection.studentId}`]) as unknown as string[],
    expiresAt: new Date(now.getTime() + ttlHours * 3600_000).toISOString(),
    sourcePerm: OPS_PERM[kind],
    contentKind: kind,
    sourceKind: OPS_SOURCE_KIND,
    sourceId,
    sourceStamp: specDigest(projection.spec),
  };
  return { manifest: brandStaged(m, projection), projection };
}
