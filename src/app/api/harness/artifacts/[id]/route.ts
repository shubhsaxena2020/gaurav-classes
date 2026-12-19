import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { clientIp, getUser } from "@/lib/auth";
import { rateLimit, USER_LIMITS } from "@/lib/rate-limit";
import { artifactResolver, StorageNotConfigured } from "@/server/harness/artifacts/runtime";
import { loadAuthorityFromDb } from "@/server/harness/artifacts/acl";
import { deliverArtifact } from "@/server/harness/artifacts/delivery";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

/**
 * First-party, session-gated delivery (C-03): no provider URL is ever issued, so revocation is immediate. Authority and object
 * rights are re-read on every request. Responses are no-store with a generic object name. HTML artifacts are attachment-only
 * downloads (no in-app preview from this route: the global frame-deny policy stays in force).
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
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
    r = await deliverArtifact({ db, resolve: artifactResolver(), loadAuthority: loadAuthorityFromDb(db), user: { id: u.id, name: u.name }, ip: await clientIp(), signal: req.signal }, id);
  } catch (e) {
    return NextResponse.json({ error: e instanceof StorageNotConfigured ? "File storage is not configured." : "Files are temporarily unavailable. Please try again." }, { status: 503, headers: noStore });
  }
  if (r.status !== 200) return NextResponse.json(r.body, { status: r.status, headers: noStore });
  return new Response(new Uint8Array(r.bytes), {
    headers: {
      ...noStore,
      "Content-Type": r.contentType,
      "Content-Disposition": `attachment; filename="${r.filename}"`,
      "Content-Length": String(r.bytes.length),
      // Even a stray HTML artifact cannot run script, load anything, or be framed.
      "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    },
  });
}
