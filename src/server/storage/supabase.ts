import { UserError } from "@/lib/errors";
import { SIGNED_URL_TTL_SECONDS } from "./token";
import type { FileStore } from "./index";

/**
 * Supabase Storage as a file store. The project already has SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (Vercel integration), so uploads work with no
 * extra account. The bucket is PRIVATE: nothing is readable without a signed link, and links are minted server-side only after the app's own
 * authorisation check (the same callers as R2). Plain fetch against the Storage REST API, no SDK: three endpoints (create bucket, upload, sign), and
 * @supabase/storage-js would add a dependency and its own fetch/ws shims to a serverless function for no gain.
 */
export type SupabaseConfig = { url: string; serviceKey: string; bucket: string };

export function supabaseConfig(env: NodeJS.ProcessEnv = process.env): SupabaseConfig | null {
  const url = env.SUPABASE_URL?.trim().replace(/\/+$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceKey || !/^https?:\/\//.test(url)) return null;
  return { url, serviceKey, bucket: env.SUPABASE_STORAGE_BUCKET?.trim() || "gaurav-docs" };
}

const encodeKey = (key: string) => key.split("/").map(encodeURIComponent).join("/");
const ensured = new Set<string>();

async function ensureBucket(c: SupabaseConfig, f: typeof fetch): Promise<void> {
  const id = `${c.url}|${c.bucket}`;
  if (ensured.has(id)) return;
  const res = await f(`${c.url}/storage/v1/bucket`, {
    method: "POST",
    headers: { Authorization: `Bearer ${c.serviceKey}`, apikey: c.serviceKey, "Content-Type": "application/json" },
    body: JSON.stringify({ id: c.bucket, name: c.bucket, public: false, file_size_limit: 5 * 1024 * 1024 }),
  });
  if (res.ok) return void ensured.add(id);
  // Already there is the normal case after the first upload: Supabase answers 400/409 with "already exists".
  const text = await res.text().catch(() => "");
  if (res.status === 409 || /already exists|Duplicate/i.test(text)) return void ensured.add(id);
  throw new UserError("The file store is not available right now. Please try again.");
}

export function supabaseStore(c: SupabaseConfig, f: typeof fetch = fetch): FileStore {
  const auth = { Authorization: `Bearer ${c.serviceKey}`, apikey: c.serviceKey };
  const upload = (key: string, bytes: Buffer, contentType: string) =>
    f(`${c.url}/storage/v1/object/${encodeURIComponent(c.bucket)}/${encodeKey(key)}`, { method: "POST", headers: { ...auth, "Content-Type": contentType, "x-upsert": "false", "Cache-Control": "private, max-age=0" }, body: new Uint8Array(bytes) });
  return {
    kind: "supabase",
    async put(key, bytes, contentType) {
      await ensureBucket(c, f);
      let res = await upload(key, bytes, contentType);
      if (res.status === 404) {
        // Bucket was deleted behind our back: create it again once and retry.
        ensured.delete(`${c.url}|${c.bucket}`);
        await ensureBucket(c, f);
        res = await upload(key, bytes, contentType);
      }
      if (!res.ok) throw new UserError("The file store did not accept the upload. Please try again.");
    },
    async remove(key) {
      const res = await f(`${c.url}/storage/v1/object/${encodeURIComponent(c.bucket)}/${encodeKey(key)}`, { method: "DELETE", headers: auth });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        if (res.status === 404 || /not.?found/i.test(text)) return; // already gone: a retry succeeds
        throw new UserError("The file store did not delete the file.");
      }
    },
    async signedGetUrl(key, o) {
      const res = await f(`${c.url}/storage/v1/object/sign/${encodeURIComponent(c.bucket)}/${encodeKey(key)}`, {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ expiresIn: SIGNED_URL_TTL_SECONDS }),
      });
      if (!res.ok) throw new UserError("This file could not be opened. Please try again.");
      const { signedURL } = (await res.json()) as { signedURL?: string };
      if (!signedURL) throw new UserError("This file could not be opened. Please try again.");
      const full = `${c.url}/storage/v1${signedURL.startsWith("/") ? "" : "/"}${signedURL}`;
      // `download=<name>` makes Storage answer with Content-Disposition: attachment; inline links are left as they are.
      return o.disposition === "attachment" ? `${full}${full.includes("?") ? "&" : "?"}download=${encodeURIComponent(o.filename.replace(/[^\w.\- ]/g, "_"))}` : full;
    },
  };
}
