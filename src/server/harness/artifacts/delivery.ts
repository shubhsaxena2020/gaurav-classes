/**
 * Session-gated delivery (C-03), kept separate from the route so every branch is testable. One object-denial policy: every refusal
 * after sign-in is the same 404 body, so a caller cannot tell "exists but not yours" from "no such file". Data problems are a typed 503.
 * The whole decision and the audit write commit in ONE transaction (inside readForDownload): a failed audit write denies delivery.
 */
import type { DB } from "@/db";
import { auditLog } from "@/db/schema";
import type { AuthorityFor, HarnessEnabled } from "./acl";
import { readForDownload } from "./store";

export type DeliveryDeps = { db: DB; authorityFor: AuthorityFor; user: { id: string; name: string }; ip: string; session?: { id: string; userId: string; version: number }; enabled?: HarnessEnabled; now?: Date };
export type DeliveryResult =
  | { status: 200; bytes: Buffer; contentType: string; filename: string }
  | { status: 401 | 404 | 503; body: { error: string } };

export const ARTIFACT_ID_RE = /^art_[0-9a-f-]{36}$/;
const NOT_AVAILABLE = { status: 404 as const, body: { error: "This file is not available." } };
const UNAVAILABLE = { status: 503 as const, body: { error: "Files are temporarily unavailable. Please try again." } };

async function audit(db: DB, user: { id: string; name: string }, action: string, id: string, ip: string, details: Record<string, unknown>) {
  await db.insert(auditLog).values({ userId: user.id, userName: user.name, branchId: null, action, entity: "artifact", entityId: id, details, ip });
}

export async function deliverArtifact(d: DeliveryDeps, id: string): Promise<DeliveryResult> {
  if (!ARTIFACT_ID_RE.test(id)) return NOT_AVAILABLE;
  const r = await readForDownload(d.db, d.authorityFor, d.user.id, id, { now: d.now, enabled: d.enabled, session: d.session, release: (tx, info) => audit(tx, d.user, "harness.artifact.download", id, d.ip, info) });
  if (!r.ok) {
    if (r.why === "unavailable") return UNAVAILABLE;
    if (r.why === "session") return { status: 401, body: { error: "Sign in required" } };
    try { await audit(d.db, d.user, "harness.artifact.denied", id, d.ip, { why: r.why }); } catch { /* the denial itself still stands */ }
    return NOT_AVAILABLE;
  }
  return { status: 200, bytes: r.bytes, contentType: r.contentType, filename: r.filename };
}
