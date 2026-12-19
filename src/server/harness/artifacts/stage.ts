/**
 * Manifest staging (H3-01). A manifest is built ONLY here, from typed source references, against freshly loaded authority:
 * the author must currently hold the source permission and every object right; every extra audience member must too.
 * `saveArtifact` accepts nothing else (runtime brand check), so there are no caller-built manifests.
 */
import type { DB } from "@/db";
import { authorizeEffect, type ArtifactManifest, type Authority, type AuthorityLoader } from "../core/contract";
import { maxData, type DataClass } from "../core/ids";
import { ARTIFACT_PERM, holdsRight } from "./acl";
import { LIMITS } from "./limits";

/** Permissions a document may be sourced from, and the data class its content takes from that source. Allowlisted: anything else is refused. */
export const SOURCE_PERMS = {
  "fees.view": "D2",
  "reports.view": "D2",
  "students.view": "D2",
  "progress.view": "D2",
  "attendance.mark": "D2",
  "batches.view": "D1",
  "tests.manage": "D1",
} as const satisfies Record<string, DataClass>;
export type SourcePerm = keyof typeof SOURCE_PERMS;
export const isSourcePerm = (p: string): p is SourcePerm => Object.hasOwn(SOURCE_PERMS, p);

/** `paper`: student-facing questions, never keys. `key`: answer key and solutions, teacher-only. `report`: tables and text. */
export const CONTENT_KINDS = ["report", "paper", "key"] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];

export type ObjectRight = { kind: "batch" | "branch"; id: string };
export type SourceSpec = { perm: SourcePerm; rights: ObjectRight[] };

export type StoredManifest = ArtifactManifest & { sourcePerm: string; contentKind: ContentKind };
export type StagedManifest = Readonly<StoredManifest>;
const STAGED = new WeakSet<object>();
export const isStaged = (m: unknown): m is StagedManifest => typeof m === "object" && m !== null && STAGED.has(m);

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

export async function stageManifest(
  db: DB,
  a: {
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
  },
): Promise<StagedManifest> {
  const now = a.now ?? new Date();
  if (!isSourcePerm(a.source.perm)) throw new StagingDenied("source permission is not allowed");
  if (a.contentKind !== "report" && a.source.perm !== "tests.manage") throw new StagingDenied("papers and keys must be sourced from tests.manage");
  if (a.source.rights.length === 0 || a.source.rights.length > 50) throw new StagingDenied("name 1 to 50 source object rights");
  if (a.contentKind !== "report" && !a.source.rights.some((r) => r.kind === "batch")) throw new StagingDenied("papers and keys need a batch source");
  await mustHold(db, a.authority, a.source, "author");
  const extras = [...new Set(a.extraAudience ?? [])].filter((id) => id !== a.authority.actorId);
  if (extras.length > 50) throw new StagingDenied("audience is too large");
  for (const id of extras) await mustHold(db, await a.loadAuthority(id), a.source, "audience member");
  const sensitivity = maxData([SOURCE_PERMS[a.source.perm], a.heldPrivate ? "D2" : "D1"]);
  const m: StoredManifest = {
    artifactId: "art_00000000-0000-4000-8000-000000000000", // replaced with the real id at save
    ownerActorId: a.authority.actorId,
    runId: a.runId,
    purpose: a.purpose.slice(0, 64),
    sensitivity,
    acl: { kind: "actors", actorIds: [a.authority.actorId, ...extras] },
    tainted: a.tainted,
    requires: a.source.rights.map((r) => `${r.kind}:${r.id}`),
    expiresAt: new Date(now.getTime() + (a.ttlHours ?? LIMITS.defaultTtlHours) * 3600_000).toISOString(),
    sourcePerm: a.source.perm,
    contentKind: a.contentKind,
  };
  const out = Object.freeze(m);
  STAGED.add(out);
  return out;
}

/** Renderer audience is DERIVED from the stored content kind, never chosen by the caller. */
export const audienceFor = (k: ContentKind): "student" | "teacher" => (k === "key" ? "teacher" : "student");
