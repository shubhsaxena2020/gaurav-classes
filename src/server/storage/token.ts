import { createHmac, timingSafeEqual } from "node:crypto";

/** Signed download links expire after 10 minutes (SPEC section 8). */
export const SIGNED_URL_TTL_SECONDS = 600;

function key() {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 32) {
    if (process.env.NODE_ENV === "production" && process.env.VERCEL) throw new Error("AUTH_SECRET must be set (>= 32 chars) in production");
    return "dev-only-insecure-secret-change-me-0123456789";
  }
  return s;
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const mac = (payload: string) => createHmac("sha256", key()).update(`file-url:${payload}`).digest();

export type FileTokenPayload = { k: string; u: string; exp: number; d: "inline" | "attachment" };

/** Link for the demo file store: bound to one file key, one signed-in user and an expiry. */
export function signFileToken(p: { key: string; userId: string; disposition: "inline" | "attachment"; ttlSeconds?: number; now?: number }): string {
  const exp = Math.floor((p.now ?? Date.now()) / 1000) + (p.ttlSeconds ?? SIGNED_URL_TTL_SECONDS);
  const payload = b64(JSON.stringify({ k: p.key, u: p.userId, exp, d: p.disposition } satisfies FileTokenPayload));
  return `${payload}.${b64(mac(payload))}`;
}

export type TokenCheck = { ok: true; payload: FileTokenPayload } | { ok: false; reason: "malformed" | "bad-signature" | "expired" };

export function verifyFileToken(token: string, now = Date.now()): TokenCheck {
  const [payload, sig] = token.split(".");
  if (!payload || !sig || token.split(".").length !== 2) return { ok: false, reason: "malformed" };
  const given = Buffer.from(sig, "base64url");
  const want = mac(payload);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return { ok: false, reason: "bad-signature" };
  try {
    const p = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as FileTokenPayload;
    if (typeof p.k !== "string" || typeof p.u !== "string" || typeof p.exp !== "number") return { ok: false, reason: "malformed" };
    if (Math.floor(now / 1000) > p.exp) return { ok: false, reason: "expired" };
    return { ok: true, payload: p };
  } catch {
    return { ok: false, reason: "malformed" };
  }
}
