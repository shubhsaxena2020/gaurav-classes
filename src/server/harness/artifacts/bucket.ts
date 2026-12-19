/**
 * Dedicated private bucket abstraction for artifacts (H-09/H-10). Separate from the app's document bucket, with its own
 * explicit per-file limit. Keys are generated here from validated ids only, never from caller text (no path traversal).
 * The adapter VERIFIES the bucket's privacy and size limit before it will write (H3-02) and only treats an explicit
 * "object absent" answer as absence (H3-05).
 */
import { LIMITS } from "./limits";

export interface ArtifactBucket {
  readonly name: string;
  put(key: string, bytes: Buffer, contentType: string, signal?: AbortSignal): Promise<void>;
  /** Null only for an explicit "no such object". Any other failure throws. Never returns more than LIMITS.artifactBytes. */
  get(key: string, signal?: AbortSignal): Promise<Buffer | null>;
  /** Success or an explicit "no such object" resolve; every other outcome throws, so the caller keeps the object charged. */
  delete(key: string, signal?: AbortSignal): Promise<void>;
}
/** Resolves the bucket recorded on an artifact row. Unknown names return null (never guessed, never the current bucket). */
export type BucketResolver = (name: string) => ArtifactBucket | null;
export const singleBucket = (b: ArtifactBucket): BucketResolver => (name) => (name === b.name ? b : null);

const KEY_RE = /^art\/[0-9a-f]{8}\/art_[0-9a-f-]{36}\.(pdf|csv|html)$/;
export const ARTIFACT_ID_RE = /^art_[0-9a-f-]{36}$/;
export function storageKeyFor(artifactId: string, kind: string): string {
  if (!ARTIFACT_ID_RE.test(artifactId) || !/^(pdf|csv|html)$/.test(kind)) throw new Error("invalid artifact id or kind");
  const key = `art/${artifactId.slice(4, 12)}/${artifactId}.${kind}`;
  if (!KEY_RE.test(key)) throw new Error("invalid storage key");
  return key;
}
export const isValidStorageKey = (k: string): boolean => KEY_RE.test(k);

/** Process-local bucket for tests and the demo deployment ONLY (see runtime.ts: a real database requires durable storage). */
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

/** Supabase answers a missing object with HTTP 404, or HTTP 400 carrying a not_found body. Anything else is NOT absence. */
async function isAbsent(res: Response): Promise<boolean> {
  if (res.status === 404) return true;
  if (res.status !== 400) return false;
  const body = (await res.json().catch(() => null)) as { statusCode?: string | number; error?: string; message?: string } | null;
  return !!body && (String(body.statusCode) === "404" || /not[_ ]found/i.test(`${body.error ?? ""} ${body.message ?? ""}`));
}

const withTimeout = (signal?: AbortSignal): AbortSignal => {
  const t = AbortSignal.timeout(LIMITS.storageMs);
  return signal ? AbortSignal.any([signal, t]) : t;
};

export class BucketMisconfigured extends Error {}

/** Supabase Storage REST (plain fetch). Never mints signed URLs. Writes are refused until the bucket is verified private with a limit <= LIMITS.artifactBytes. */
export function supabaseBucket(c: SupabaseBucketConfig, f: typeof fetch = fetch): ArtifactBucket {
  const auth = { Authorization: `Bearer ${c.serviceKey}`, apikey: c.serviceKey };
  const base = `${c.url}/storage/v1/object/${encodeURIComponent(c.bucket)}`;
  let verified: Promise<void> | null = null;
  const verify = async () => {
    const info = await f(`${c.url}/storage/v1/bucket/${encodeURIComponent(c.bucket)}`, { headers: auth, signal: withTimeout() });
    if (info.status === 404 || info.status === 400) {
      const made = await f(`${c.url}/storage/v1/bucket`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ id: c.bucket, name: c.bucket, public: false, file_size_limit: LIMITS.artifactBytes }), signal: withTimeout() });
      if (!made.ok && made.status !== 409) throw new BucketMisconfigured("artifact bucket cannot be created");
      return verifyInfo(await f(`${c.url}/storage/v1/bucket/${encodeURIComponent(c.bucket)}`, { headers: auth, signal: withTimeout() }));
    }
    return verifyInfo(info);
  };
  const verifyInfo = async (res: Response) => {
    if (!res.ok) throw new BucketMisconfigured("artifact bucket cannot be inspected");
    const j = (await res.json().catch(() => null)) as { public?: boolean; file_size_limit?: number | null } | null;
    if (!j || j.public !== false) throw new BucketMisconfigured("artifact bucket is not private");
    if (typeof j.file_size_limit !== "number" || j.file_size_limit <= 0 || j.file_size_limit > LIMITS.artifactBytes) throw new BucketMisconfigured("artifact bucket has no acceptable size limit");
  };
  // A failed verification is not cached: the next call inspects again, and writes stay denied until the bucket is correct.
  const ensure = () => (verified ??= verify().catch((e) => { verified = null; throw e; }));
  return {
    name: c.bucket,
    async put(key, bytes, contentType, signal) {
      if (!isValidStorageKey(key)) throw new Error("invalid storage key");
      await ensure();
      const res = await f(`${base}/${key}`, { method: "POST", headers: { ...auth, "Content-Type": contentType, "x-upsert": "true", "Cache-Control": "private, max-age=0" }, body: new Uint8Array(bytes), signal: withTimeout(signal) });
      if (!res.ok) throw new Error("artifact bucket rejected the object");
    },
    async get(key, signal) {
      if (!isValidStorageKey(key)) return null;
      await ensure();
      const res = await f(`${c.url}/storage/v1/object/authenticated/${encodeURIComponent(c.bucket)}/${key}`, { headers: auth, signal: withTimeout(signal) });
      // Only an error status is inspected for absence; cloning a success body would tee the stream and stall a cap-abort.
      if (!res.ok && (await isAbsent(res))) return null;
      if (!res.ok || !res.body) throw new Error("artifact bucket read failed");
      const declared = Number(res.headers.get("content-length") ?? 0);
      if (declared > LIMITS.artifactBytes) throw new Error("object too large");
      // Running cap: a missing or false length cannot make us buffer more than the limit.
      const chunks: Uint8Array[] = [];
      let n = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        n += value.length;
        if (n > LIMITS.artifactBytes) { await reader.cancel().catch(() => {}); throw new Error("object too large"); }
        chunks.push(value);
      }
      return Buffer.concat(chunks);
    },
    async delete(key, signal) {
      if (!isValidStorageKey(key)) throw new Error("invalid storage key");
      const res = await f(`${base}/${key}`, { method: "DELETE", headers: auth, signal: withTimeout(signal) });
      if (res.ok) return;
      if (await isAbsent(res)) return;
      throw new Error("artifact bucket delete failed");
    },
  };
}
