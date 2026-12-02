import type { NextRequest } from "next/server";

/** Plain-form POST endpoints have no built-in CSRF check like server actions do, so refuse a request whose Origin is another site. */
export function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true; // same-site form posts from older browsers may omit it; cookies are SameSite=Lax anyway
  try {
    return new URL(origin).host === (req.headers.get("x-forwarded-host") ?? req.headers.get("host"));
  } catch {
    return false;
  }
}

/** Only same-site paths are allowed as a place to go back to. */
export const safeBack = (v: FormDataEntryValue | null, fallback: string) => safePath(typeof v === "string" ? v : "", fallback);

/**
 * Same-site paths only. Browsers read a backslash after the first slash, or a tab or newline there, like a second slash
 * ("/\evil.com" means "//evil.com", another site), so a second slash, any backslash and any control character are refused.
 */
export const safePath = (s: string, fallback: string) => (/^\/(?![/\\])[^\\\u0000-\u001f]*$/.test(s) ? s : fallback);
