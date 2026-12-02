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
export const safeBack = (v: FormDataEntryValue | null, fallback: string) => {
  const s = typeof v === "string" ? v : "";
  return s.startsWith("/") && !s.startsWith("//") ? s : fallback;
};
