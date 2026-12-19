/**
 * Artifact store: atomic byte reservation (H-10), private bucket write, manifest persistence, guarded download and purge.
 * No renderer is imported here (renderers live behind render/index.ts and are only loaded by `createArtifact`'s caller path).
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { harnessArtifactBudget, harnessArtifacts } from "@/db/harness/artifacts";
import { newArtifactId } from "../core/ids";
import { ArtifactManifestSchema, manifestProblems, type ArtifactManifest, type ArtifactRef, type AuthorityLoader } from "../core/contract";
import { decideDownload, type DenyWhy } from "./acl";
import { storageKeyFor, type ArtifactBucket } from "./bucket";
import { CONTENT_TYPES, LIMITS, type ArtifactKind } from "./limits";

export class BudgetExhausted extends Error {
  constructor(readonly which: "retained" | "monthly" | "actor", msg: string) {
    super(msg);
  }
}

export type SaveInput = {
  kind: ArtifactKind;
  bytes: Buffer;
  /** Display name (never used as the delivered object name). */
  name: string;
  manifest: Omit<ArtifactManifest, "artifactId" | "expiresAt"> & { expiresAt?: string };
  pinned?: boolean;
};

const monthKey = (d: Date) => d.toISOString().slice(0, 7);

/** Atomically reserve `n` bytes. Locks the single budget row, so two concurrent saves cannot both pass. */
async function reserveBytes(db: DB, n: number, actorId: string, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.insert(harnessArtifactBudget).values({ id: "global", capBytes: LIMITS.retainedCapBytes, monthCapBytes: LIMITS.monthlyCapBytes }).onConflictDoNothing();
    const [b] = await tx.select().from(harnessArtifactBudget).where(eq(harnessArtifactBudget.id, "global")).for("update");
    const mk = monthKey(now);
    const monthBytes = b.monthKey === mk ? b.monthBytes : 0;
    if (b.retainedBytes + n > b.capBytes) throw new BudgetExhausted("retained", "The artifact storage budget is used up. Delete or let old files expire, then retry.");
    if (monthBytes + n > b.monthCapBytes) throw new BudgetExhausted("monthly", "This month's artifact budget is used up.");
    const [u] = await tx
      .select({ used: sql<number>`coalesce(sum(${harnessArtifacts.bytes}), 0)::bigint` })
      .from(harnessArtifacts)
      .where(and(eq(harnessArtifacts.ownerActorId, actorId), inArray(harnessArtifacts.status, ["reserved", "ready", "purge_pending"])));
    if (Number(u.used) + n > LIMITS.perActorBytes) throw new BudgetExhausted("actor", "Your artifact quota is used up.");
    await tx.update(harnessArtifactBudget).set({ retainedBytes: b.retainedBytes + n, monthKey: mk, monthBytes: monthBytes + n, updatedAt: now }).where(eq(harnessArtifactBudget.id, "global"));
  });
}

async function releaseBytes(db: DB, n: number, now: Date): Promise<void> {
  await db.update(harnessArtifactBudget).set({ retainedBytes: sql`greatest(${harnessArtifactBudget.retainedBytes} - ${n}, 0)`, updatedAt: now }).where(eq(harnessArtifactBudget.id, "global"));
}

/** Remaining retained bytes and whether the alert threshold is crossed (for an owner-visible warning). */
export async function budgetStatus(db: DB): Promise<{ retainedBytes: number; capBytes: number; alert: boolean }> {
  const [b] = await db.select().from(harnessArtifactBudget).where(eq(harnessArtifactBudget.id, "global"));
  const retainedBytes = b?.retainedBytes ?? 0;
  const capBytes = b?.capBytes ?? LIMITS.retainedCapBytes;
  return { retainedBytes, capBytes, alert: retainedBytes >= capBytes * LIMITS.alertFraction };
}

/**
 * Save rendered bytes as a private artifact. Order: size cap -> manifest rules -> atomic reservation -> object write -> mark ready.
 * A blocked reservation writes nothing. A failed write releases the bytes only after the object is confirmed absent.
 */
export async function saveArtifact(db: DB, bucket: ArtifactBucket, input: SaveInput, now = new Date()): Promise<ArtifactRef> {
  if (input.bytes.length === 0 || input.bytes.length > LIMITS.artifactBytes) throw new BudgetExhausted("retained", `artifact must be 1..${LIMITS.artifactBytes} bytes`);
  const artifactId = newArtifactId();
  const expiresAt = input.manifest.expiresAt ?? new Date(now.getTime() + LIMITS.defaultTtlHours * 3600_000).toISOString();
  const manifest = ArtifactManifestSchema.parse({ ...input.manifest, artifactId, expiresAt });
  const problems = manifestProblems(manifest, now.getTime());
  if (problems.length) throw new Error(`invalid manifest: ${problems.join("; ")}`);

  await reserveBytes(db, input.bytes.length, manifest.ownerActorId, now);
  const key = storageKeyFor(artifactId, input.kind);
  await db.insert(harnessArtifacts).values({
    id: artifactId, ownerActorId: manifest.ownerActorId, runId: manifest.runId, purpose: manifest.purpose, sensitivity: manifest.sensitivity,
    acl: manifest.acl, tainted: manifest.tainted, requires: manifest.requires, kind: input.kind, name: input.name.slice(0, 120),
    bytes: input.bytes.length, sha256: createHash("sha256").update(input.bytes).digest("hex"), bucket: bucket.name, storageKey: key,
    status: "reserved", pinned: input.pinned ?? false, createdAt: now, expiresAt: new Date(expiresAt),
  });
  try {
    await bucket.put(key, input.bytes, CONTENT_TYPES[input.kind]);
  } catch (e) {
    // Ambiguous write: confirm the object is gone before returning the bytes; otherwise leave it for the purge handler.
    let gone = false;
    try {
      await bucket.delete(key);
      gone = true;
    } catch {}
    if (gone) {
      await db.update(harnessArtifacts).set({ status: "deleted", deletedAt: now }).where(eq(harnessArtifacts.id, artifactId));
      await releaseBytes(db, input.bytes.length, now);
    } else await db.update(harnessArtifacts).set({ status: "purge_pending" }).where(eq(harnessArtifacts.id, artifactId));
    throw e;
  }
  await db.update(harnessArtifacts).set({ status: "ready" }).where(eq(harnessArtifacts.id, artifactId));
  return { artifactId, kind: input.kind, bytes: input.bytes.length, name: input.name.slice(0, 120) };
}

export type Delivery = { ok: true; bytes: Buffer; kind: ArtifactKind; contentType: string; filename: string; manifest: ArtifactManifest } | { ok: false; why: DenyWhy };

/** Generic object name: never the user-visible title (no PII, no header injection). */
export const genericFilename = (artifactId: string, kind: string): string => `document-${artifactId.slice(4, 12)}.${kind}`;

/** Authorise against freshly loaded authority and CURRENT object rights, then read the object. Counts egress. */
export async function readForDownload(db: DB, bucket: ArtifactBucket, loadAuthority: AuthorityLoader, actorId: string, artifactId: string, now = new Date()): Promise<Delivery> {
  const [row] = await db.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, artifactId));
  if (!row) return { ok: false, why: "not_found" };
  const manifest = ArtifactManifestSchema.parse({
    artifactId: row.id, ownerActorId: row.ownerActorId, runId: row.runId, purpose: row.purpose, sensitivity: row.sensitivity, acl: row.acl,
    tainted: row.tainted, requires: row.requires, expiresAt: row.expiresAt.toISOString(),
  });
  const auth = await loadAuthority(actorId);
  const d = await decideDownload(db, auth, manifest, row.status, now.getTime());
  if (!d.ok) return { ok: false, why: d.why };
  const bytes = await bucket.get(row.storageKey);
  if (!bytes) return { ok: false, why: "not_found" };
  await db.update(harnessArtifactBudget).set({ egressBytes: sql`${harnessArtifactBudget.egressBytes} + ${bytes.length}` }).where(eq(harnessArtifactBudget.id, "global"));
  const kind = row.kind as ArtifactKind;
  return { ok: true, bytes, kind, contentType: CONTENT_TYPES[kind], filename: genericFilename(row.id, row.kind), manifest };
}

/**
 * Purge handler (WP-02 registers it on its retention job). Guarded batch: expired unpinned artifacts, stale reservations and
 * earlier failed deletes. Bytes return to the budget ONLY after the object delete succeeded.
 */
export async function purgeArtifacts(db: DB, bucket: ArtifactBucket, now = new Date(), batch = 50): Promise<{ purged: number; failed: number }> {
  const staleReserved = new Date(now.getTime() - 15 * 60_000);
  const rows = await db
    .select()
    .from(harnessArtifacts)
    .where(sql`(${harnessArtifacts.status} = 'purge_pending') or (${harnessArtifacts.status} = 'ready' and ${harnessArtifacts.pinned} = false and ${harnessArtifacts.expiresAt} < ${now}) or (${harnessArtifacts.status} = 'reserved' and ${harnessArtifacts.createdAt} < ${staleReserved})`)
    .limit(Math.min(batch, 200));
  let purged = 0;
  let failed = 0;
  for (const r of rows) {
    await db.update(harnessArtifacts).set({ status: "purge_pending" }).where(eq(harnessArtifacts.id, r.id));
    try {
      await bucket.delete(r.storageKey);
    } catch {
      failed += 1;
      continue;
    }
    await db.update(harnessArtifacts).set({ status: "deleted", deletedAt: now }).where(and(eq(harnessArtifacts.id, r.id), eq(harnessArtifacts.status, "purge_pending")));
    await releaseBytes(db, r.bytes, now);
    purged += 1;
  }
  return { purged, failed };
}
