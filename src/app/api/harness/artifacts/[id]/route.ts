import { NextResponse } from "next/server";
import { getDb, isDemoMode } from "@/db";
import { clientIp, getUser } from "@/lib/auth";
import { rateLimit, USER_LIMITS } from "@/lib/rate-limit";
import { harnessEnabled } from "@/server/harness/core/enabled";
import { loadAuthorityFromDb } from "@/server/harness/artifacts/acl";
import { deliverArtifact } from "@/server/harness/artifacts/delivery";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

/**
 * First-party, session-gated delivery (C-03): no provider URL is ever issued, so revocation is immediate. The session, authority and
 * object rights are re-read on every request, inside the same transaction that writes the audit row. Responses are no-store with a
 * generic object name. Files are attachment-only downloads (no in-app preview: the global frame-deny policy stays in force).
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!harnessEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404, headers: noStore });
  const unavailable = () => NextResponse.json({ error: "Files are temporarily unavailable. Please try again." }, { status: 503, headers: noStore });
  let u;
  try {
    u = await getUser();
  } catch {
    return unavailable();
  }
  if (!u) return NextResponse.json({ error: "Sign in required" }, { status: 401, headers: noStore });
  const rl = rateLimit(`u:harness-artifacts:${u.id}`, USER_LIMITS.files.limit, USER_LIMITS.files.windowMs);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { ...noStore, "Retry-After": String(rl.retryAfterSec) } });
  const { id } = await params;
  let r;
  try {
    const db = await getDb();
    // Demo mode keeps no per-session row (see userFromToken), so the session row is checked only against a real database.
    const session = isDemoMode() ? undefined : { id: u.sessionId, userId: u.id, version: u.sessionVersion };
    r = await deliverArtifact({ db, authorityFor: loadAuthorityFromDb, user: { id: u.id, name: u.name }, ip: await clientIp(), session }, id);
  } catch {
    return unavailable();
  }
  if (r.status !== 200) return NextResponse.json(r.body, { status: r.status, headers: { ...noStore } });
  return new Response(new Uint8Array(r.bytes), {
    headers: {
      ...noStore,
      "Content-Type": r.contentType,
      "Content-Disposition": `attachment; filename="${r.filename}"`,
      "Content-Length": String(r.bytes.length),
      "Content-Security-Policy": "sandbox; default-src 'none'; frame-ancestors 'none'",
    },
  });
}
