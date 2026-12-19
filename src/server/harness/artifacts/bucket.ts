/**
 * Dedicated private bucket abstraction for artifacts (H-09/H-10). Separate from the app's document bucket, with its own
 * explicit per-file limit. Keys are generated here from validated ids only, never from caller text (no path traversal).
 */
import { LIMITS } from "./limits";

export interface ArtifactBucket {
  readonly name: string;
  put(key: string, bytes: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  /** Idempotent: deleting a missing object succeeds. Throws only on a real failure. */
  delete(key: string): Promise<void>;
}

const KEY_RE = /^art\/[0-9a-f]{8}\/art_[0-9a-f-]{36}\.(pdf|csv|html)$/;
export const ARTIFACT_ID_RE = /^art_[0-9a-f-]{36}$/;
export function storageKeyFor(artifactId: string, kind: string): string {
  if (!ARTIFACT_ID_RE.test(artifactId) || !/^(pdf|csv|html)$/.test(kind)) throw new Error("invalid artifact id or kind");
  const key = `art/${artifactId.slice(4, 12)}/${artifactId}.${kind}`;
  if (!KEY_RE.test(key)) throw new Error("invalid storage key");
  return key;
}
export const isValidStorageKey = (k: string): boolean => KEY_RE.test(k);

/** Process-local bucket for tests and the demo deployment. */
export function memoryBucket(name = "harness-artifacts-mem"): ArtifactBucket & { objects: Map<string, Buffer>; failNextDelete?: boolean; failNextPut?: boolean } {
  const objects = new Map<string, Buffer>();
  const b = {
    name,
    objects,
    failNextDelete: false,
    failNextPut: false,
    async put(key: string, bytes: Buffer) {
      if (!isValidStorageKey(key)) throw new Error("invalid storage key");
      if (bytes.length > LIMITS.artifactBytes) throw new Error("object too large");
      if (b.failNextPut) { b.failNextPut = false; throw new Error("put failed"); }
      objects.set(key, Buffer.from(bytes));
    },
    async get(key: string) {
      return objects.get(key) ?? null;
    },
    async delete(key: string) {
      if (b.failNextDelete) { b.failNextDelete = false; throw new Error("delete failed"); }
      objects.delete(key);
    },
  };
  return b;
}

export type SupabaseBucketConfig = { url: string; serviceKey: string; bucket: string };
/** Env for the DEDICATED bucket (SUPABASE_ARTIFACT_BUCKET, default "harness-artifacts"); null when storage is not configured. */
export function supabaseBucketConfig(env: NodeJS.ProcessEnv = process.env): SupabaseBucketConfig | null {
  const url = env.SUPABASE_URL?.trim().replace(/\/+$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceKey || !/^https?:\/\//.test(url)) return null;
  return { url, serviceKey, bucket: env.SUPABASE_ARTIFACT_BUCKET?.trim() || "harness-artifacts" };
}

/** Supabase Storage REST (plain fetch, like the existing store). The bucket is private with a hard per-file limit; no signed URLs are ever minted. */
export function supabaseBucket(c: SupabaseBucketConfig, f: typeof fetch = fetch): ArtifactBucket {
  const auth = { Authorization: `Bearer ${c.serviceKey}`, apikey: c.serviceKey };
  const base = `${c.url}/storage/v1/object/${encodeURIComponent(c.bucket)}`;
  let ensured = false;
  const ensure = async () => {
    if (ensured) return;
    const res = await f(`${c.url}/storage/v1/bucket`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ id: c.bucket, name: c.bucket, public: false, file_size_limit: LIMITS.artifactBytes }) });
    const text = res.ok ? "" : await res.text().catch(() => "");
    if (!res.ok && res.status !== 409 && !/already exists|Duplicate/i.test(text)) throw new Error("artifact bucket unavailable");
    ensured = true;
  };
  return {
    name: c.bucket,
    async put(key, bytes, contentType) {
      if (!isValidStorageKey(key)) throw new Error("invalid storage key");
      await ensure();
      const res = await f(`${base}/${key}`, { method: "POST", headers: { ...auth, "Content-Type": contentType, "x-upsert": "true", "Cache-Control": "private, max-age=0" }, body: new Uint8Array(bytes) });
      if (!res.ok) throw new Error("artifact bucket rejected the object");
    },
    async get(key) {
      if (!isValidStorageKey(key)) return null;
      const res = await f(`${c.url}/storage/v1/object/authenticated/${encodeURIComponent(c.bucket)}/${key}`, { headers: auth });
      if (res.status === 404 || res.status === 400) return null;
      if (!res.ok) throw new Error("artifact bucket read failed");
      const len = Number(res.headers.get("content-length") ?? 0);
      if (len > LIMITS.artifactBytes) throw new Error("object too large");
      return Buffer.from(await res.arrayBuffer());
    },
    async delete(key) {
      if (!isValidStorageKey(key)) throw new Error("invalid storage key");
      const res = await f(`${base}/${key}`, { method: "DELETE", headers: auth });
      if (!res.ok && res.status !== 404 && res.status !== 400) throw new Error("artifact bucket delete failed");
    },
  };
}
