/** createArtifact: DocSpec in, private artifact out. Size checks run before the renderer is even loaded; the budget is reserved before the write. */
import type { DB } from "@/db";
import type { ArtifactRef } from "../core/contract";
import type { ArtifactBucket } from "./bucket";
import type { Audience } from "./docspec";
import type { ArtifactKind } from "./limits";
import { renderDocSpec } from "./render";
import { saveArtifact, type SaveInput } from "./store";

export async function createArtifact(
  db: DB,
  bucket: ArtifactBucket,
  args: { spec: unknown; kind: ArtifactKind; audience?: Audience; name: string; manifest: SaveInput["manifest"]; pinned?: boolean },
  now = new Date(),
): Promise<ArtifactRef> {
  const { bytes } = await renderDocSpec(args.spec, args.kind, args.audience ?? "student");
  return saveArtifact(db, bucket, { kind: args.kind, bytes, name: args.name, manifest: args.manifest, pinned: args.pinned }, now);
}
