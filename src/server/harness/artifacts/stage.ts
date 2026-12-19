/**
 * Manifest staging (H3-01). A manifest is built ONLY here, from typed source references, against freshly loaded authority:
 * the author must currently hold the source permission and every object right; every extra audience member must too.
 * `saveArtifact` accepts nothing else (runtime brand check over a frozen snapshot), so there are no caller-built or later-mutated manifests.
 *  - origin "model": the document BODY comes from a model, so it may only claim low-sensitivity sources and only the report kind.
 *  - papers and keys are built by `stageTestDocument` from the database rows themselves; the model supplies only a test id.
 */
import type { DB } from "@/db";
import { authorizeEffect, type ArtifactManifest, type Authority, type AuthorityLoader } from "../core/contract";
import { maxData } from "../core/ids";
import { ARTIFACT_PERM, holdsRight } from "./acl";
import { LIMITS } from "./limits";
import { loadTestProjection, projectionDigest } from "./source";
import { isSourcePerm, MODEL_SOURCE_PERMS, SOURCE_PERMS, type ContentKind, type SourcePerm } from "./source-perms";
import type { DocSpec } from "./docspec";

export { CONTENT_KINDS, isSourcePerm, MODEL_SOURCE_PERMS, SOURCE_PERMS } from "./source-perms";
export type { ContentKind, SourcePerm } from "./source-perms";

export type ObjectRight = { kind: "batch" | "branch"; id: string };
export type SourceSpec = { perm: SourcePerm; rights: ObjectRight[] };

export type StoredManifest = ArtifactManifest & { sourcePerm: string; contentKind: ContentKind; sourceKind?: "test"; sourceId?: string; sourceStamp?: string };
export type StagedManifest = Readonly<StoredManifest>;

/** Brand + immutability: a staged manifest is deep-frozen AND its JSON snapshot is recorded; any later change un-brands it. */
const STAGED = new WeakMap<object, string>();
export const isStaged = (m: unknown): m is StagedManifest => typeof m === "object" && m !== null && STAGED.get(m) === JSON.stringify(m);
/** Server-built document body for projection-sourced manifests (papers and keys). The caller cannot supply or replace it. */
const PROJECTIONS = new WeakMap<object, DocSpec>();
export const projectionOf = (m: object): DocSpec | undefined => PROJECTIONS.get(m);

export class StagingDenied extends Error {
  constructor(readonly why: string) {
    super(`artifact staging denied: ${why}`);
  }
}

async function mustHold(db: DB, auth: Authority | null, source: SourceSpec, who: string): Promise<void> {
  if (!auth || !auth.active) throw new StagingDenied(`${who} is not active`);
  if (!authorizeEffect(auth, ARTIFACT_PERM)) throw new StagingDenied(`${who} may not use artifacts`);
  if (!authorizeEffect(auth, source.perm)) throw new StagingDenied(`${who} lacks ${source.perm}`);
  for (const r of source.rights) if (!(await holdsRight(db, auth, `${r.kind}:${r.id}`))) throw new StagingDenied(`${who} lacks ${r.kind} right`);
}

type StageArgs = {
  authority: Authority;
  loadAuthority: AuthorityLoader;
  runId: string;
  purpose: string;
  contentKind: ContentKind;
  source: SourceSpec;
  /** The run has held D2/D3 data: raises the class even for a D1 source. */
  heldPrivate: boolean;
  tainted: boolean;
  /** Additional named staff who may read it. Each must hold the same source permission and rights NOW. */
  extraAudience?: string[];
  ttlHours?: number;
  now?: Date;
  /** "model" (the default for tools): the body is model-written, so only low-sensitivity report sources are accepted. */
  origin?: "server" | "model";
};

async function stageInternal(db: DB, a: StageArgs, projection?: { testId: string; spec: DocSpec }): Promise<StagedManifest> {
  // Snapshot every caller-owned input BEFORE the first await: later mutation by the caller cannot change what is checked or stored.
  const now = a.now ?? new Date();
  const perm = a.source.perm;
  const rights = a.source.rights.map((r) => ({ kind: r.kind, id: r.id }));
  const extras = [...new Set(a.extraAudience ?? [])];
  const { contentKind, origin = "server" } = a;
  const src: SourceSpec = { perm, rights };
  if (!isSourcePerm(perm)) throw new StagingDenied("source permission is not allowed");
  if (origin === "model" && (contentKind !== "report" || !(MODEL_SOURCE_PERMS as readonly string[]).includes(perm))) throw new StagingDenied("a model-written document may only be a low-sensitivity report");
  if (contentKind !== "report" && !projection) throw new StagingDenied("papers and keys are built from a test by stageTestDocument");
  if (contentKind !== "report" && perm !== "tests.manage") throw new StagingDenied("papers and keys must be sourced from tests.manage");
  if (rights.length === 0 || rights.length > 50) throw new StagingDenied("name 1 to 50 source object rights");
  if (contentKind !== "report" && !rights.some((r) => r.kind === "batch")) throw new StagingDenied("papers and keys need a batch source");
  await mustHold(db, a.authority, src, "author");
  const others = extras.filter((id) => id !== a.authority.actorId);
  if (others.length > 50) throw new StagingDenied("audience is too large");
  for (const id of others) await mustHold(db, await a.loadAuthority(id), src, "audience member");
  const m: StoredManifest = {
    artifactId: "art_00000000-0000-4000-8000-000000000000", // replaced with the real id at save
    ownerActorId: a.authority.actorId,
    runId: a.runId,
    purpose: a.purpose.slice(0, 64),
    sensitivity: maxData([SOURCE_PERMS[perm], a.heldPrivate ? "D2" : "D1"]),
    acl: Object.freeze({ kind: "actors" as const, actorIds: Object.freeze([a.authority.actorId, ...others]) as unknown as string[] }),
    tainted: a.tainted,
    requires: Object.freeze(rights.map((r) => `${r.kind}:${r.id}`)) as unknown as string[],
    expiresAt: new Date(now.getTime() + (a.ttlHours ?? LIMITS.defaultTtlHours) * 3600_000).toISOString(),
    sourcePerm: perm,
    contentKind,
    ...(projection ? { sourceKind: "test" as const, sourceId: projection.testId, sourceStamp: projectionDigest(projection.spec) } : {}),
  };
  const out = Object.freeze(m);
  STAGED.set(out, JSON.stringify(out));
  if (projection) PROJECTIONS.set(out, projection.spec);
  return out;
}

export const stageManifest = (db: DB, a: StageArgs): Promise<StagedManifest> => stageInternal(db, a);

/**
 * Paper or key built from the test's own rows. The rights are DERIVED from the test (its batch), the body is the server projection,
 * and the stored digest ties the file to exactly this revision of the test.
 */
export async function stageTestDocument(db: DB, a: Omit<StageArgs, "source" | "contentKind" | "origin"> & { testId: string; contentKind: "paper" | "key" }): Promise<StagedManifest> {
  const proj = await loadTestProjection(db, a.testId);
  if (!proj) throw new StagingDenied("test not found or has no questions");
  return stageInternal(db, { ...a, source: { perm: "tests.manage", rights: [{ kind: "batch", id: proj.batchId }] }, origin: "server" }, { testId: proj.testId, spec: proj.spec });
}

/** Renderer audience is DERIVED from the stored content kind, never chosen by the caller. */
export const audienceFor = (k: ContentKind): "student" | "teacher" => (k === "key" ? "teacher" : "student");
