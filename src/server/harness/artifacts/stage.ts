/**
 * Manifest staging. A manifest is built ONLY here, from a test id, against freshly loaded authority: the author must currently hold
 * `tests.manage` and the test's batch. `saveArtifact` accepts nothing else (runtime brand check over a frozen snapshot).
 * Papers and answer keys are built from the database rows themselves (source.ts); the model supplies only a test id. The audience is the
 * author alone: no sharing in Release 1.
 */
import type { DB } from "@/db";
import { authorizeEffect, type ArtifactManifest, type Authority } from "../core/contract";
import { ARTIFACT_PERM, holdsRight, SOURCE_PERM } from "./acl";
import { LIMITS } from "./limits";
import { loadTestProjection, projectionDigest } from "./source";
import type { DocSpec } from "./docspec";
import type { OpsKind } from "../ops/kinds";

export const CONTENT_KINDS = ["paper", "key"] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];

/** `test` sources are WP-03 papers and keys; `ops` sources are the WP-08 single-student reissues (ops/stage.ts). */
export type StoredManifest = ArtifactManifest & { sourcePerm: string; contentKind: ContentKind | OpsKind; sourceKind: "test" | "ops"; sourceId: string; sourceStamp: string };
export type StagedManifest = Readonly<StoredManifest>;

/** Brand + immutability: a staged manifest is deep-frozen AND its JSON snapshot is recorded; any later change un-brands it. */
const STAGED = new WeakMap<object, string>();
export const isStaged = (m: unknown): m is StagedManifest => typeof m === "object" && m !== null && STAGED.get(m) === JSON.stringify(m);
/** The frozen server-built document body of a staged manifest. The caller cannot supply or replace it. */
const PROJECTIONS = new WeakMap<object, { spec: DocSpec }>();
export const projectionOf = (m: object): { spec: DocSpec } | undefined => PROJECTIONS.get(m);

/** The ONE way a manifest becomes "staged": deep-freeze it, record its JSON snapshot and attach the server-built body. Used by every stager. */
export function brandStaged(m: StoredManifest, projection: { spec: DocSpec }): StagedManifest {
  const out = Object.freeze(m);
  STAGED.set(out, JSON.stringify(out));
  PROJECTIONS.set(out, projection);
  return out;
}

export class StagingDenied extends Error {
  constructor(readonly why: string) {
    super(`artifact staging denied: ${why}`);
  }
}

export type StageArgs = {
  authority: Authority;
  runId: string;
  purpose: string;
  testId: string;
  contentKind: ContentKind;
  /** The run has held D2/D3 data: raises the class even for this D1 source. */
  heldPrivate: boolean;
  tainted: boolean;
  ttlHours?: number;
  now?: Date;
};

/** Paper or key built from the test's own rows. The batch right is DERIVED from the test; the stored digest ties the file to exactly this revision of it. */
export async function stageTestDocument(db: DB, a: StageArgs): Promise<StagedManifest> {
  // Snapshot every caller-owned input BEFORE the first await: later mutation by the caller cannot change what is checked or stored.
  const auth: Authority = { ...a.authority, branchIds: [...a.authority.branchIds] };
  const { runId, testId, contentKind, heldPrivate, tainted } = a;
  const purpose = a.purpose.slice(0, 64);
  const now = a.now ?? new Date();
  const ttlHours = a.ttlHours ?? LIMITS.defaultTtlHours;
  if (!(CONTENT_KINDS as readonly string[]).includes(contentKind)) throw new StagingDenied("content kind is not allowed");
  if (!auth.active) throw new StagingDenied("author is not active");
  if (!authorizeEffect(auth, ARTIFACT_PERM)) throw new StagingDenied("author may not use artifacts");
  if (!authorizeEffect(auth, SOURCE_PERM)) throw new StagingDenied(`author lacks ${SOURCE_PERM}`);
  const proj = await loadTestProjection(db, testId);
  if (!proj) throw new StagingDenied("test not found, has no questions, or holds a question that cannot be printed");
  const right = `batch:${proj.batchId}`;
  if (!(await holdsRight(db, auth, right))) throw new StagingDenied("author lacks the test's batch");
  const m: StoredManifest = {
    artifactId: "art_00000000-0000-4000-8000-000000000000", // replaced with the real id at save
    ownerActorId: auth.actorId,
    runId,
    purpose,
    sensitivity: heldPrivate ? "D2" : "D1",
    acl: Object.freeze({ kind: "actors" as const, actorIds: Object.freeze([auth.actorId]) as unknown as string[] }),
    tainted,
    requires: Object.freeze([right]) as unknown as string[],
    expiresAt: new Date(now.getTime() + ttlHours * 3600_000).toISOString(),
    sourcePerm: SOURCE_PERM,
    contentKind,
    sourceKind: "test",
    sourceId: proj.testId,
    sourceStamp: projectionDigest(proj),
  };
  return brandStaged(m, proj);
}

/** Renderer audience is DERIVED from the stored content kind, never chosen by the caller. */
export const audienceFor = (k: string): "student" | "teacher" => (k === "key" ? "teacher" : "student");
