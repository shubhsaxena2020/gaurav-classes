/**
 * createArtifact: DocSpec in, private artifact out. Order: cancellation -> existing effect -> cheap budget gate -> size checks and
 * serialised render (deadline-aware) -> atomic reservation -> object write -> finalise. The manifest must come from `stageManifest`.
 */
import type { DB } from "@/db";
import type { ArtifactRef } from "../core/contract";
import type { ArtifactBucket } from "./bucket";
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
  bucket: ArtifactBucket,
  args: { /** Ignored for projection-sourced manifests (papers and keys): their body is built by the server. */ spec?: unknown; kind: ArtifactKind; name: string; manifest: StagedManifest; effectKey?: string; pinDays?: number; signal?: AbortSignal; deadlineAt?: number },
  now = new Date(),
): Promise<ArtifactRef> {
  if (args.signal?.aborted || (args.deadlineAt !== undefined && Date.now() >= args.deadlineAt)) throw new ArtifactCancelled("cancelled before render");
  if (args.effectKey) {
    const done = await findByEffect(db, args.effectKey, args.manifest.ownerActorId);
    if (done) return done;
  }
  await assertRoom(db, args.manifest.ownerActorId);
  const { bytes } = await renderDocSpec(projectionOf(args.manifest) ?? args.spec, args.kind, audienceFor(args.manifest.contentKind), { marking: markingFor(args.manifest), signal: args.signal, deadlineAt: args.deadlineAt });
  if (args.signal?.aborted || (args.deadlineAt !== undefined && Date.now() >= args.deadlineAt)) throw new ArtifactCancelled("cancelled after render");
  return saveArtifact(db, bucket, { kind: args.kind, bytes, name: args.name, manifest: args.manifest, effectKey: args.effectKey, pinDays: args.pinDays, signal: args.signal, deadlineAt: args.deadlineAt }, now);
}
