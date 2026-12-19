import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { clientIp, getUser } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { rateLimit, USER_LIMITS } from "@/lib/rate-limit";
import { ARTIFACT_ID_RE } from "@/server/harness/artifacts/bucket";
import { artifactBucket } from "@/server/harness/artifacts/runtime";
import { loadAuthorityFromDb } from "@/server/harness/artifacts/acl";
import { readForDownload } from "@/server/harness/artifacts/store";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
// One generic message for every denial: a caller cannot tell "no such file" from "not yours".
const DENIED = { error: "This file is not available." };

/**
 * First-party, session-gated delivery (C-03): no provider URL is ever issued, so revocation is immediate. Authority and object
 * rights are re-read from the database on every request. Responses are no-store, use a generic object name, and are audited.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "Sign in required" }, { status: 401, headers: noStore });
  const rl = rateLimit(`u:harness-artifacts:${u.id}`, USER_LIMITS.files.limit, USER_LIMITS.files.windowMs);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { ...noStore, "Retry-After": String(rl.retryAfterSec) } });
  const { id } = await params;
  if (!ARTIFACT_ID_RE.test(id)) return NextResponse.json(DENIED, { status: 404, headers: noStore });
  const db = await getDb();
  const r = await readForDownload(db, artifactBucket(), loadAuthorityFromDb(db), u.id, id);
  const ip = await clientIp();
  if (!r.ok) {
    await audit(db, { userId: u.id, userName: u.name, action: "harness.artifact.denied", entity: "artifact", entityId: id, details: { why: r.why }, ip });
    return NextResponse.json(DENIED, { status: r.why === "not_found" ? 404 : 403, headers: noStore });
  }
  await audit(db, { userId: u.id, userName: u.name, action: "harness.artifact.download", entity: "artifact", entityId: id, details: { kind: r.kind, bytes: r.bytes.length }, ip });
  return new Response(new Uint8Array(r.bytes), {
    headers: {
      ...noStore,
      "Content-Type": r.contentType,
      "Content-Disposition": `attachment; filename="${r.filename}"`,
      "Content-Length": String(r.bytes.length),
      // Even a stray HTML artifact cannot run script or load anything.
      "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}
