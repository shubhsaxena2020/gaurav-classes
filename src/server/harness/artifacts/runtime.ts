/**
 * Chooses the bucket for this deployment. With a real database, durable storage is REQUIRED: a process-local bucket would let one
 * instance mark an object ready that another cannot read (H3-05). The memory bucket exists only for the demo database and tests.
 */
import { dbMode } from "@/db";
import { memoryBucket, singleBucket, supabaseBucket, supabaseBucketConfig, type ArtifactBucket, type BucketResolver } from "./bucket";

const g = globalThis as unknown as { __gcArtifactMem?: ArtifactBucket };

export class StorageNotConfigured extends Error {}

export function artifactBucket(): ArtifactBucket {
  const c = supabaseBucketConfig();
  if (c) return supabaseBucket(c);
  if (dbMode() === "postgres") throw new StorageNotConfigured("durable artifact storage is required with a live database");
  return (g.__gcArtifactMem ??= memoryBucket("harness-artifacts-demo"));
}

/** Allowlist of buckets this deployment may read from or delete in: exactly the configured one. A recorded foreign name resolves to null. */
export const artifactResolver = (): BucketResolver => singleBucket(artifactBucket());
