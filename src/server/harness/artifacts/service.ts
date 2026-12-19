/**
 * createArtifact: staged test document in, private artifact out. Order: cancellation -> existing effect -> cheap budget gate -> serialised
 * render (deadline-aware) of the SERVER projection -> one save transaction. The manifest must come from `stageTestDocument`; the body is
 * the projection that manifest carries, so no caller text is ever rendered.
 */
import type { DB } from "@/db";
import type { ArtifactRef } from "../core/contract";
import type { AuthorityFor, HarnessEnabled } from "./acl";
import type { ArtifactKind } from "./limits";
import { renderDocSpec } from "./render";
import { audienceFor, projectionOf, type StagedManifest } from "./stage";
import { ArtifactCancelled, assertRoom, findByEffect, saveArtifact } from "./store";

/** Code-owned marking printed in every format. Callers cannot change or remove it. */
export function markingFor(m: Pick<StagedManifest, "sensitivity" | "contentKind">): string {
  const level = m.sensitivity === "D0" || m.sensitivity === "D1" ? "Internal" : "Private and confidential";
  const kind = m.contentKind === "key" ? " Answer key: teachers only." : "";
  return `Gaurav Classes. ${level}. Prepared by the assistant for authorised staff only; do not forward.${kind}`;
}

export async function createArtifact(
  db: DB,
  authorityFor: AuthorityFor,
  args: { kind: ArtifactKind; name: string; manifest: StagedManifest; effectKey?: string; signal?: AbortSignal; deadlineAt?: number; enabled?: HarnessEnabled },
  now = new Date(),
): Promise<ArtifactRef> {
  if (args.signal?.aborted || (args.deadlineAt !== undefined && Date.now() >= args.deadlineAt)) throw new ArtifactCancelled("cancelled before render");
  const projection = projectionOf(args.manifest);
  if (!projection) throw new Error("manifest must come from stageTestDocument");
  if (args.effectKey) {
    const done = await findByEffect(db, args.effectKey, args.manifest.ownerActorId);
    if (done) return done;
  }
  await assertRoom(db, args.manifest.ownerActorId);
  const { bytes } = await renderDocSpec(projection.spec, args.kind, audienceFor(args.manifest.contentKind), { marking: markingFor(args.manifest), signal: args.signal, deadlineAt: args.deadlineAt });
  if (args.signal?.aborted || (args.deadlineAt !== undefined && Date.now() >= args.deadlineAt)) throw new ArtifactCancelled("cancelled after render");
  return saveArtifact(db, authorityFor, { kind: args.kind, bytes, name: args.name, manifest: args.manifest, effectKey: args.effectKey, signal: args.signal, deadlineAt: args.deadlineAt, enabled: args.enabled }, now);
}
