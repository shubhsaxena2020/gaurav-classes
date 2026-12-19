/** Chooses the bucket for this deployment: the dedicated Supabase bucket when configured, otherwise a process-local demo bucket. */
import { memoryBucket, supabaseBucket, supabaseBucketConfig, type ArtifactBucket } from "./bucket";

const g = globalThis as unknown as { __gcArtifactMem?: ArtifactBucket };

export function artifactBucket(): ArtifactBucket {
  const c = supabaseBucketConfig();
  if (c) return supabaseBucket(c);
  return (g.__gcArtifactMem ??= memoryBucket("harness-artifacts-demo"));
}
