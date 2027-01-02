import { randomUUID } from "node:crypto";
import { isDemoMode } from "@/db";
import { UserError } from "@/lib/errors";
import { presignGet, signDelete, signPut } from "./sigv4";
import { SIGNED_URL_TTL_SECONDS, signFileToken, verifyFileToken } from "./token";
import { demoSeedFile } from "./demo-files";
import { supabaseConfig, supabaseStore } from "./supabase";

/**
 * File storage behind one interface. Items remember which adapter holds them (`storage_kind`), so moving a
 * single item to another store is a data change:
 *  - r2:   Cloudflare R2 over its S3 API (presigned GET links, 10 minute expiry). Needs the R2_* env vars.
 *  - supabase: Supabase Storage (private bucket, short-lived signed links). Used when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set and R2 is not.
 *  - demo: in-memory store for the demo deployment (no R2 account). Links are HMAC-signed, expire after
 *          10 minutes and are bound to the signed-in user, served by /api/files/<token>.
 */
export type FileKind = "r2" | "supabase" | "demo";
export type Disposition = "inline" | "attachment";
export type SignOpts = { userId: string; disposition: Disposition; filename: string; now?: number };

export interface FileStore {
  kind: FileKind;
  put(key: string, bytes: Buffer, contentType: string): Promise<void>;
  /** Deletes one object. Deleting an object that is already gone succeeds, so a retry is always safe. */
  remove(key: string): Promise<void>;
  /** Async for stores that must ask a service to sign (Supabase); the others compute the link locally. */
  signedGetUrl(key: string, o: SignOpts): string | Promise<string>;
}

export type R2Config = { accountId: string; accessKeyId: string; secretAccessKey: string; bucket: string };

export function r2Config(env: NodeJS.ProcessEnv = process.env): R2Config | null {
  const { R2_ACCOUNT_ID: accountId, R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secretAccessKey, R2_BUCKET: bucket } = env;
  return accountId && accessKeyId && secretAccessKey && bucket ? { accountId, accessKeyId, secretAccessKey, bucket } : null;
}

export function r2Store(c: R2Config): FileStore {
  const host = `${c.accountId}.r2.cloudflarestorage.com`;
  const creds = { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, region: "auto" };
  const path = (key: string) => `/${c.bucket}/${key}`;
  return {
    kind: "r2",
    async put(key, bytes, contentType) {
      const s = signPut({ ...creds, host, path: path(key), body: bytes, contentType });
      const res = await fetch(s.url, { method: "PUT", headers: s.headers, body: new Uint8Array(bytes) });
      if (!res.ok) throw new UserError("The file store did not accept the upload. Please try again.");
    },
    async remove(key) {
      const s = signDelete({ ...creds, host, path: path(key) });
      const res = await fetch(s.url, { method: "DELETE", headers: s.headers });
      if (!res.ok && res.status !== 404) throw new UserError("The file store did not delete the file.");
    },
    signedGetUrl(key, o) {
      const cd = `${o.disposition}; filename="${o.filename.replace(/[^\w.\- ]/g, "_")}"`;
      return presignGet({ ...creds, host, path: path(key), expiresSeconds: SIGNED_URL_TTL_SECONDS, now: o.now ? new Date(o.now) : undefined, extra: { "response-content-disposition": cd } });
    },
  };
}

type Blob = { bytes: Buffer; contentType: string };
const g = globalThis as unknown as { __gcFiles?: Map<string, Blob> };
const files = () => (g.__gcFiles ??= new Map());

export const demoStore: FileStore = {
  kind: "demo",
  async put(key, bytes, contentType) {
    files().set(key, { bytes, contentType });
  },
  async remove(key) {
    files().delete(key);
  },
  signedGetUrl(key, o) {
    return `/api/files/${signFileToken({ key, userId: o.userId, disposition: o.disposition, now: o.now })}`;
  },
};

export const readDemoFile = (key: string): Blob | null => {
  const held = files().get(key);
  if (held) return held;
  const seeded = demoSeedFile(key);
  return seeded ? { bytes: seeded, contentType: "application/pdf" } : null;
};

export function storeFor(kind: string): FileStore {
  if (kind === "demo") return demoStore;
  if (kind === "r2") {
    const c = r2Config();
    if (!c) throw new UserError("File storage is not configured.");
    return r2Store(c);
  }
  if (kind === "supabase") {
    const c = supabaseConfig();
    if (!c) throw new UserError("File storage is not configured.");
    return supabaseStore(c);
  }
  throw new UserError("This item has no downloadable file.");
}

export const UPLOADS_OFF = "File uploads are not switched on here yet.";

/** Store for new uploads: R2 when configured, else Supabase Storage when configured, else the demo store (demo mode only). */
export function uploadStore(): FileStore {
  const c = r2Config();
  if (c) return r2Store(c);
  const s = supabaseConfig();
  if (s) return supabaseStore(s);
  if (isDemoMode()) return demoStore;
  // For whoever runs the site: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or the R2_* variables). Students and parents read this message.
  throw new UserError(UPLOADS_OFF);
}

/** Whether uploads can work right now (used to enable or disable file pickers). */
export const uploadsAvailable = () => !!r2Config() || !!supabaseConfig() || isDemoMode();

export const newFileKey = (batchId: string, ext: string) => `batch/${batchId}/${randomUUID()}.${ext}`;

export type DemoFileResult = { status: 200; blob: Blob; disposition: Disposition; key: string } | { status: 400 | 403 | 404 | 410 };

/** What /api/files/<token> does: signature, expiry, and that the link was issued to the signed-in user. */
export function resolveDemoFile(token: string, userId: string, now = Date.now()): DemoFileResult {
  const v = verifyFileToken(token, now);
  if (!v.ok) return { status: v.reason === "expired" ? 410 : 400 };
  if (v.payload.u !== userId) return { status: 403 };
  const blob = readDemoFile(v.payload.k);
  return blob ? { status: 200, blob, disposition: v.payload.d, key: v.payload.k } : { status: 404 };
}
