/**
 * Extracted-text store for uploads (WP-12). Only the EXTRACTED text is kept (never the file bytes), per person, for a few days. Rules:
 *  - staff only, owner only: a person sees and uses only their own uploads (same answer for "not yours" and "not there");
 *  - the same file uploaded twice returns the same row (unique owner + sha256), so a retry never duplicates;
 *  - OCR text needs review of the exact version before use; a correction bumps the version and clears the confirmation;
 *  - per-person quotas, expiry, and delete-by-owner / delete-by-actor / purge.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { harnessUploads } from "@/db/harness/memory";
import { audit } from "@/lib/audit";
import { authorizeEffect, type Authority } from "../core/contract";
import { extractUpload } from "./extract";
import { INGEST_LIMITS, type UploadKind } from "./limits";
import type { OcrEngine } from "./ocr";
import { normaliseText } from "../memory/screen";

const DAY = 86_400_000;
export type UploadRow = typeof harnessUploads.$inferSelect;
export const uploadAllowed = (a: Authority | null | undefined): a is Authority => authorizeEffect(a ?? null, "assistant.use");
export const newUploadId = () => `upl_${randomUUID()}`;
export const isUploadId = (v: unknown): v is string => typeof v === "string" && /^upl_[0-9a-f-]{36}$/.test(v);

export type UploadMeta = { id: string; name: string; kind: UploadKind; bytes: number; chars: number; pages: number; needsReview: boolean; textVersion: number; warnings: string[]; expiresAt: string; reused: boolean };
const meta = (r: UploadRow, reused: boolean): UploadMeta => ({ id: r.id, name: r.name, kind: r.kind as UploadKind, bytes: r.bytes, chars: r.text.length, pages: r.pages, needsReview: r.needsReview, textVersion: r.textVersion, warnings: (r.warnings as string[]) ?? [], expiresAt: r.expiresAt.toISOString(), reused });

/** File name for display only: base name, no path, no control characters, bounded. Never used as a path. */
export const safeName = (n: string): string => normaliseText(n.replace(/^.*[\\/]/, "")).slice(0, 120) || "upload";

export type SaveResult = { ok: true; upload: UploadMeta } | { ok: false; reason: string };
export async function saveUpload(db: DB, auth: Authority | null, input: { name: string; bytes: Uint8Array; ocr?: OcrEngine; now: Date; ip?: string; signal?: AbortSignal }): Promise<SaveResult> {
  if (!uploadAllowed(auth)) return { ok: false, reason: "Uploads are available to staff only." };
  const sha = createHash("sha256").update(input.bytes).digest("hex");
  const [dupe] = await db.select().from(harnessUploads).where(and(eq(harnessUploads.ownerActor, auth.actorId), eq(harnessUploads.sha256, sha), gt(harnessUploads.expiresAt, input.now)));
  if (dupe) return { ok: true, upload: meta(dupe, true) };
  await db.delete(harnessUploads).where(and(eq(harnessUploads.ownerActor, auth.actorId), eq(harnessUploads.sha256, sha), lt(harnessUploads.expiresAt, input.now))); // an expired copy of the same file must not block a fresh one
  const live = await db.select({ n: sql<number>`count(*)::int`, chars: sql<number>`coalesce(sum(char_length(${harnessUploads.text})),0)::int` }).from(harnessUploads).where(and(eq(harnessUploads.ownerActor, auth.actorId), gt(harnessUploads.expiresAt, input.now)));
  const Q = INGEST_LIMITS.store;
  if (live[0].n >= Q.maxLivePerActor) return { ok: false, reason: `You already have ${Q.maxLivePerActor} files waiting. Delete one first; they are removed automatically after ${Q.ttlDays} days.` };
  const x = await extractUpload(input.name, input.bytes, { ocr: input.ocr, signal: input.signal });
  if (!x.ok) return x;
  if (live[0].chars + x.doc.text.length > Q.maxTextBytesPerActor) return { ok: false, reason: "Your waiting files take up too much space. Delete one first." };
  const id = newUploadId();
  // A same-file race loses cleanly on the unique (owner_actor, sha256) key and returns the winner's row.
  const [row] = await db
    .insert(harnessUploads)
    .values({ id, ownerActor: auth.actorId, name: safeName(input.name), kind: x.doc.kind, bytes: input.bytes.length, sha256: sha, text: x.doc.text, needsReview: x.doc.kind === "image", pages: x.doc.pages, warnings: x.doc.warnings, createdAt: input.now, expiresAt: new Date(input.now.getTime() + Q.ttlDays * DAY) })
    .onConflictDoNothing()
    .returning();
  if (!row) {
    const [w] = await db.select().from(harnessUploads).where(and(eq(harnessUploads.ownerActor, auth.actorId), eq(harnessUploads.sha256, sha)));
    return w ? { ok: true, upload: meta(w, true) } : { ok: false, reason: "That file changed at the same moment. Try again." };
  }
  // ids, kind and size only: never the name or the text
  await audit(db, { userId: auth.actorId, action: "harness.upload.save", entity: "harness_upload", entityId: id, details: { kind: row.kind, bytes: row.bytes, chars: row.text.length }, ip: input.ip });
  return { ok: true, upload: meta(row, false) };
}

/** Owner's own, unexpired upload, or null. */
export async function getUpload(db: DB, auth: Authority | null, id: string, now: Date): Promise<UploadRow | null> {
  if (!uploadAllowed(auth) || !isUploadId(id)) return null;
  const [r] = await db.select().from(harnessUploads).where(and(eq(harnessUploads.id, id), eq(harnessUploads.ownerActor, auth.actorId), gt(harnessUploads.expiresAt, now)));
  return r ?? null;
}

export async function listUploads(db: DB, auth: Authority | null, now: Date): Promise<UploadMeta[]> {
  if (!uploadAllowed(auth)) return [];
  const rows = await db.select().from(harnessUploads).where(and(eq(harnessUploads.ownerActor, auth.actorId), gt(harnessUploads.expiresAt, now))).orderBy(sql`${harnessUploads.createdAt} desc`);
  return rows.map((r) => meta(r, false));
}

/** True when the text may be used by anything downstream: not OCR, or the exact current version was confirmed by a person. */
export const readyForUse = (r: Pick<UploadRow, "needsReview" | "reviewedVersion" | "textVersion">): boolean => !r.needsReview || r.reviewedVersion === r.textVersion;

/** The show-and-correct payload for the UI: the text to show beside the picture, and the version a correction must quote. */
export const reviewPayload = (r: UploadRow) => ({ id: r.id, name: r.name, kind: r.kind as UploadKind, text: r.text.slice(0, 60_000), truncated: r.text.length > 60_000, textVersion: r.textVersion, needsReview: r.needsReview, reviewed: readyForUse(r), warnings: (r.warnings as string[]) ?? [] });

/** A person's correction. Quoting a stale version fails (someone else, or another tab, changed it). Clears any earlier confirmation. */
export async function correctUpload(db: DB, auth: Authority | null, id: string, input: { expectedVersion: number; text: string }, now: Date): Promise<{ ok: boolean; reason?: string; textVersion?: number }> {
  const row = await getUpload(db, auth, id, now);
  if (!row || !uploadAllowed(auth)) return { ok: false, reason: "That file was not found." };
  const text = input.text.replace(/\u0000/g, "");
  if (!text.trim() || text.length > INGEST_LIMITS.text.maxChars) return { ok: false, reason: "The corrected text is empty or too long." };
  const [u] = await db
    .update(harnessUploads)
    .set({ text, textVersion: row.textVersion + 1, reviewedVersion: null, reviewedBy: null, reviewedAt: null, needsReview: row.kind === "image" || row.needsReview })
    .where(and(eq(harnessUploads.id, id), eq(harnessUploads.ownerActor, auth.actorId), eq(harnessUploads.textVersion, input.expectedVersion)))
    .returning({ v: harnessUploads.textVersion });
  if (!u) return { ok: false, reason: "The text changed since you opened it. Reload and correct it again." };
  await audit(db, { userId: auth.actorId, action: "harness.upload.correct", entity: "harness_upload", entityId: id, details: { version: u.v } });
  return { ok: true, textVersion: u.v };
}

/** "These lines match the picture": confirms exactly the quoted version. */
export async function confirmUploadReview(db: DB, auth: Authority | null, id: string, version: number, now: Date): Promise<{ ok: boolean; reason?: string }> {
  const row = await getUpload(db, auth, id, now);
  if (!row || !uploadAllowed(auth)) return { ok: false, reason: "That file was not found." };
  const [u] = await db.update(harnessUploads).set({ reviewedVersion: version, reviewedBy: auth.actorId, reviewedAt: now }).where(and(eq(harnessUploads.id, id), eq(harnessUploads.ownerActor, auth.actorId), eq(harnessUploads.textVersion, version))).returning({ id: harnessUploads.id });
  if (!u) return { ok: false, reason: "The text changed since you opened it. Reload and check it again." };
  await audit(db, { userId: auth.actorId, action: "harness.upload.review", entity: "harness_upload", entityId: id, details: { version } });
  return { ok: true };
}

export async function deleteUpload(db: DB, auth: Authority | null, id: string): Promise<boolean> {
  if (!uploadAllowed(auth) || !isUploadId(id)) return false;
  return (await db.delete(harnessUploads).where(and(eq(harnessUploads.id, id), eq(harnessUploads.ownerActor, auth.actorId))).returning({ id: harnessUploads.id })).length > 0;
}
export const deleteActorUploads = async (db: DB, actorId: string): Promise<number> => (await db.delete(harnessUploads).where(eq(harnessUploads.ownerActor, actorId)).returning({ id: harnessUploads.id })).length;
/** Retention: expired uploads (and, by cascade, their stage keys) go. The single retention job calls this. */
export const purgeUploads = async (db: DB, now: Date): Promise<number> => (await db.delete(harnessUploads).where(lt(harnessUploads.expiresAt, now)).returning({ id: harnessUploads.id })).length;
