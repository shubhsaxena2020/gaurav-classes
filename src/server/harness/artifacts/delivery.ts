/**
 * Session-gated delivery (C-03), kept separate from the route so every branch is testable. One object-denial policy: every refusal
 * after sign-in is the same 404 body, so a caller cannot tell "exists but not yours" from "no such file". Storage or data problems are a
 * typed 503. Audit is written BEFORE bytes are released and a failed audit write denies delivery (fail closed).
 */
import type { DB } from "@/db";
import { auditLog } from "@/db/schema";
import type { AuthorityLoader } from "../core/contract";
import { ARTIFACT_ID_RE, type BucketResolver } from "./bucket";
import { envHarnessEnabled, type HarnessEnabled } from "./acl";
import { readForDownload } from "./store";

export type DeliveryDeps = { db: DB; resolve: BucketResolver; loadAuthority: AuthorityLoader; user: { id: string; name: string }; ip: string; enabled?: HarnessEnabled; now?: Date };
export type DeliveryResult =
  | { status: 200; bytes: Buffer; contentType: string; filename: string }
  | { status: 404 | 503; body: { error: string } };

const NOT_AVAILABLE = { status: 404 as const, body: { error: "This file is not available." } };

async function audit(db: DB, user: { id: string; name: string }, action: string, id: string, ip: string, details: Record<string, unknown>) {
  await db.insert(auditLog).values({ userId: user.id, userName: user.name, branchId: null, action, entity: "artifact", entityId: id, details, ip });
}

export async function deliverArtifact(d: DeliveryDeps, id: string): Promise<DeliveryResult> {
  if (!ARTIFACT_ID_RE.test(id)) return NOT_AVAILABLE;
  let r;
  try {
    r = await readForDownload(d.db, d.resolve, d.loadAuthority, d.user.id, id, d.now ?? new Date(), d.enabled ?? envHarnessEnabled);
  } catch {
    return { status: 503, body: { error: "Files are temporarily unavailable. Please try again." } };
  }
  if (!r.ok) {
    if (r.why === "unavailable") return { status: 503, body: { error: "Files are temporarily unavailable. Please try again." } };
    try { await audit(d.db, d.user, "harness.artifact.denied", id, d.ip, { why: r.why }); } catch { /* the denial itself still stands */ }
    return NOT_AVAILABLE;
  }
  try {
    await audit(d.db, d.user, "harness.artifact.download", id, d.ip, { kind: r.kind, bytes: r.bytes.length });
  } catch {
    return { status: 503, body: { error: "Files are temporarily unavailable. Please try again." } };
  }
  return { status: 200, bytes: r.bytes, contentType: r.contentType, filename: r.filename };
}
