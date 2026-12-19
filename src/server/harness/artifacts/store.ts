/**
 * Artifact store: atomic byte reservation (H-10), private bucket write, crash-recoverable finalisation and purge, guarded download.
 * No renderer is imported here (renderers live behind render/index.ts).
 * State machine (every transition is a compare-and-set): reserved -> ready | purge_pending -> deleted.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { harnessArtifactBudget, harnessArtifacts } from "@/db/harness/artifacts";
import { newArtifactId } from "../core/ids";
import { ArtifactManifestSchema, manifestProblems, type ArtifactRef, type AuthorityLoader } from "../core/contract";
import { decideDownload, envHarnessEnabled, type DenyWhy, type HarnessEnabled } from "./acl";
import { storageKeyFor, type ArtifactBucket, type BucketResolver } from "./bucket";
import { CONTENT_TYPES, LIMITS, type ArtifactKind } from "./limits";
import { isStaged, type ContentKind, type StagedManifest, type StoredManifest } from "./stage";

export class BudgetExhausted extends Error {
  constructor(readonly which: "retained" | "monthly" | "actor" | "pins", msg: string) {
    super(msg);
  }
}
export class ArtifactCancelled extends Error {
  /** True when a storage write had already started: the object may exist, so the charge is released only by purge. */
  constructor(msg: string, readonly afterWrite = false) {
    super(msg);
  }
}

export type SaveInput = {
  kind: ArtifactKind;
  bytes: Buffer;
  /** Display name kept server-side only; scrubbed from the tombstone on purge. */
  name: string;
  /** Produced by `stageManifest` only. A hand-built object is refused at runtime. */
  manifest: StagedManifest;
  /** Stable key for one effect (run + input digest). A retry with the same key returns the existing artifact without a new charge. */
  effectKey?: string;
  /** Extends the artifact's life (max LIMITS.pinMaxDays) and counts against the per-actor pin quota. */
  pinDays?: number;
  signal?: AbortSignal;
  /** Absolute run deadline (epoch ms): checked under the reservation lock, before the write, and again before the file becomes ready. */
  deadlineAt?: number;
};
const pastDeadline = (i: Pick<SaveInput, "signal" | "deadlineAt">) => !!i.signal?.aborted || (i.deadlineAt !== undefined && Date.now() >= i.deadlineAt);

const periodKey = (d: Date) => `m:${d.toISOString().slice(0, 7)}`;
const ACTIVE = ["reserved", "ready", "purge_pending"];

/** Cheap read-only gate used BEFORE rendering: refuses early when the budget cannot possibly take another file. */
export async function assertRoom(db: DB, actorId: string, minBytes = 1): Promise<void> {
  const [b] = await db.select().from(harnessArtifactBudget).where(eq(harnessArtifactBudget.id, "global"));
  if (b && b.retainedBytes + minBytes > b.capBytes) throw new BudgetExhausted("retained", "The artifact storage budget is used up.");
  const [u] = await db.select({ used: sql<number>`coalesce(sum(${harnessArtifacts.bytes}), 0)::bigint` }).from(harnessArtifacts).where(and(eq(harnessArtifacts.ownerActorId, actorId), inArray(harnessArtifacts.status, ACTIVE)));
  if (Number(u.used) + minBytes > LIMITS.perActorBytes) throw new BudgetExhausted("actor", "Your artifact quota is used up.");
}

/** Remaining retained bytes and whether the alert threshold is crossed (for an owner-visible warning). */
export async function budgetStatus(db: DB): Promise<{ retainedBytes: number; capBytes: number; alert: boolean }> {
  const [b] = await db.select().from(harnessArtifactBudget).where(eq(harnessArtifactBudget.id, "global"));
  const retainedBytes = b?.retainedBytes ?? 0;
  const capBytes = b?.capBytes ?? LIMITS.retainedCapBytes;
  return { retainedBytes, capBytes, alert: retainedBytes >= capBytes * LIMITS.alertFraction };
}

type Row = typeof harnessArtifacts.$inferSelect;
const toRef = (r: Pick<Row, "id" | "kind" | "bytes" | "name">): ArtifactRef => ({ artifactId: r.id, kind: r.kind as ArtifactKind, bytes: r.bytes, name: r.name });

/**
 * ONE transaction under the budget lock: checks (global, month, actor, pins), the reservation ROW and every counter commit together,
 * so concurrent saves cannot both pass and a lost worker cannot leave quota charged without a row for purge to find (H3-03).
 */
async function reserve(db: DB, input: SaveInput, id: string, bucketName: string, now: Date): Promise<{ existing: Row } | { row: Row }> {
  const n = input.bytes.length;
  const m = input.manifest;
  const pinUntil = input.pinDays ? new Date(now.getTime() + Math.min(input.pinDays, LIMITS.pinMaxDays) * 86400_000) : null;
  const expiresAt = new Date(Math.max(Date.parse(m.expiresAt), pinUntil?.getTime() ?? 0));
  return db.transaction(async (tx) => {
    await tx.insert(harnessArtifactBudget).values({ id: "global", capBytes: LIMITS.retainedCapBytes, monthCapBytes: 0 }).onConflictDoNothing();
    const [g] = await tx.select().from(harnessArtifactBudget).where(eq(harnessArtifactBudget.id, "global")).for("update");
    if (pastDeadline(input)) throw new ArtifactCancelled("cancelled while waiting for the reservation");
    if (input.effectKey) {
      const [ex] = await tx.select().from(harnessArtifacts).where(eq(harnessArtifacts.effectKey, input.effectKey));
      if (ex) return { existing: ex };
    }
    if (g.retainedBytes + n > g.capBytes) throw new BudgetExhausted("retained", "The artifact storage budget is used up. Delete or let old files expire, then retry.");
    // The accounting month comes from the server clock, never from a caller's timestamp (a late job cannot reopen an old month).
    const pk = periodKey(new Date());
    await tx.insert(harnessArtifactBudget).values({ id: pk, capBytes: LIMITS.monthlyCapBytes, monthCapBytes: LIMITS.monthlyCapBytes }).onConflictDoNothing();
    const [p] = await tx.select().from(harnessArtifactBudget).where(eq(harnessArtifactBudget.id, pk)).for("update");
    if (p.monthBytes + n > p.capBytes) throw new BudgetExhausted("monthly", "This month's artifact budget is used up.");
    const [u] = await tx
      .select({ used: sql<number>`coalesce(sum(${harnessArtifacts.bytes}), 0)::bigint`, pinned: sql<number>`coalesce(sum(case when ${harnessArtifacts.pinnedUntil} > ${now} then ${harnessArtifacts.bytes} else 0 end), 0)::bigint` })
      .from(harnessArtifacts)
      .where(and(eq(harnessArtifacts.ownerActorId, m.ownerActorId), inArray(harnessArtifacts.status, ACTIVE)));
    if (Number(u.used) + n > LIMITS.perActorBytes) throw new BudgetExhausted("actor", "Your artifact quota is used up.");
    if (pinUntil && Number(u.pinned) + n > LIMITS.pinnedBytesPerActor) throw new BudgetExhausted("pins", "Your pinned-file quota is used up.");
    const [row] = await tx
      .insert(harnessArtifacts)
      .values({
        id, ownerActorId: m.ownerActorId, runId: m.runId, purpose: m.purpose, sensitivity: m.sensitivity, acl: m.acl, tainted: m.tainted, requires: m.requires,
        kind: input.kind, name: input.name.slice(0, 120), bytes: n, sha256: createHash("sha256").update(input.bytes).digest("hex"), bucket: bucketName,
        storageKey: storageKeyFor(id, input.kind), status: "reserved", pinned: !!pinUntil, pinnedUntil: pinUntil, sourcePerm: m.sourcePerm, contentKind: m.contentKind,
        sourceKind: m.sourceKind ?? null, sourceId: m.sourceId ?? null, sourceStamp: m.sourceStamp ?? null,
        effectKey: input.effectKey ?? null, createdAt: now, expiresAt,
      })
      .returning();
    await tx.update(harnessArtifactBudget).set({ retainedBytes: g.retainedBytes + n, updatedAt: now }).where(eq(harnessArtifactBudget.id, "global"));
    await tx.update(harnessArtifactBudget).set({ monthBytes: p.monthBytes + n, updatedAt: now }).where(eq(harnessArtifactBudget.id, pk));
    return { row };
  });
}

/** Tombstone transition + quota release in ONE statement-set: bytes return only for the single winner of the CAS. */
async function tombstone(db: DB, id: string, from: { status: string; token?: string }, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const won = await tx
      .update(harnessArtifacts)
      .set({ status: "deleted", deletedAt: now, name: "", acl: {}, requires: [], sha256: "", runId: "", purpose: "", sourcePerm: "", sourceKind: null, sourceId: null, sourceStamp: null, effectKey: null, leaseToken: null, leaseUntil: null })
      .where(and(eq(harnessArtifacts.id, id), eq(harnessArtifacts.status, from.status), from.token ? eq(harnessArtifacts.leaseToken, from.token) : undefined))
      .returning({ bytes: harnessArtifacts.bytes });
    if (!won.length) return false;
    await tx.update(harnessArtifactBudget).set({ retainedBytes: sql`greatest(${harnessArtifactBudget.retainedBytes} - ${won[0].bytes}, 0)`, updatedAt: now }).where(eq(harnessArtifactBudget.id, "global"));
    return true;
  });
}

/**
 * Save rendered bytes as a private artifact. Order: size cap -> staged-manifest check -> atomic reservation (row + counters) ->
 * object write -> compare-and-set to ready. A blocked reservation writes nothing. A failed or late write releases bytes only after
 * the object is confirmed absent.
 */
export async function saveArtifact(db: DB, bucket: ArtifactBucket, input: SaveInput, now = new Date()): Promise<ArtifactRef> {
  if (!isStaged(input.manifest)) throw new Error("manifest must come from stageManifest");
  if (input.bytes.length === 0 || input.bytes.length > LIMITS.artifactBytes) throw new BudgetExhausted("retained", `artifact must be 1..${LIMITS.artifactBytes} bytes`);
  const id = newArtifactId();
  const m: StoredManifest = { ...input.manifest, artifactId: id };
  ArtifactManifestSchema.parse(m);
  const problems = manifestProblems(m, now.getTime());
  if (problems.length) throw new Error(`invalid manifest: ${problems.join("; ")}`);
  if (input.signal?.aborted) throw new ArtifactCancelled("cancelled before reservation");

  const r = await reserve(db, input, id, bucket.name, now);
  if ("existing" in r) {
    if (r.existing.ownerActorId !== m.ownerActorId || r.existing.status !== "ready") throw new Error("this effect is still in progress or has expired; retry later");
    return toRef(r.existing);
  }
  const key = r.row.storageKey;
  try {
    if (pastDeadline(input)) throw new ArtifactCancelled("cancelled before write");
    const left = input.deadlineAt === undefined ? undefined : Math.max(input.deadlineAt - Date.now(), 1);
    const sig = left === undefined ? input.signal : input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(left)]) : AbortSignal.timeout(left);
    await bucket.put(key, input.bytes, CONTENT_TYPES[input.kind], sig);
    if (pastDeadline(input)) throw new ArtifactCancelled("cancelled after write", true); // the catch below removes the object
  } catch (e) {
    // A definite refusal from storage (the call returned an error) means nothing was written. A timeout, an abort or a failure AFTER a
    // successful write is ambiguous: the row stays charged and purge deletes twice, a settle window apart, before releasing the bytes.
    const definite = e instanceof Error && !/^(Abort|Timeout)Error$/.test(e.name) && !(e instanceof ArtifactCancelled && e.afterWrite);
    let gone = false;
    try {
      await bucket.delete(key);
      gone = true;
    } catch {}
    if (gone && definite) await tombstone(db, id, { status: "reserved" }, now);
    else await db.update(harnessArtifacts).set({ status: "purge_pending", sweptAt: gone ? now : null, leaseToken: null, leaseUntil: null }).where(and(eq(harnessArtifacts.id, id), eq(harnessArtifacts.status, "reserved")));
    throw e;
  }
  const ready = await db.update(harnessArtifacts).set({ status: "ready", finalisedAt: new Date() }).where(and(eq(harnessArtifacts.id, id), eq(harnessArtifacts.status, "reserved"))).returning({ id: harnessArtifacts.id });
  if (!ready.length) {
    // The reservation was claimed by purge while the upload was in flight. The row is NOT tombstoned until its second delete pass, so a
    // failed delete here is still covered; this is a best-effort early removal.
    await bucket.delete(key).catch(() => {});
    throw new Error("reservation expired before the file was finalised");
  }
  return toRef({ id, kind: input.kind, bytes: input.bytes.length, name: input.name.slice(0, 120) });
}

export type Delivery = { ok: true; bytes: Buffer; kind: ArtifactKind; contentType: string; filename: string; manifest: StoredManifest } | { ok: false; why: DenyWhy };

/** Generic object name: never the user-visible title (no PII, no header injection). */
export const genericFilename = (artifactId: string, kind: string): string => `document-${artifactId.slice(4, 12)}.${kind}`;

export function manifestOf(row: Row): StoredManifest {
  return { ...ArtifactManifestSchema.parse({ artifactId: row.id, ownerActorId: row.ownerActorId, runId: row.runId, purpose: row.purpose, sensitivity: row.sensitivity, acl: row.acl, tainted: row.tainted, requires: row.requires, expiresAt: row.expiresAt.toISOString() }), sourcePerm: row.sourcePerm, contentKind: row.contentKind as ContentKind, ...(row.sourceKind === "test" && row.sourceId ? { sourceKind: "test" as const, sourceId: row.sourceId, sourceStamp: row.sourceStamp ?? "" } : {}) };
}

/**
 * Authorise against freshly loaded authority and CURRENT object rights, read the object from the bucket RECORDED on the row (allowlisted
 * by the resolver), verify length and digest, then RE-CHECK everything and commit the release in ONE transaction: the row is locked
 * FOR SHARE, the decision is re-run on that transaction, and `release` (the audit write) commits with it. A right revoked while the
 * object was being read therefore denies the file. Any storage or data problem is "unavailable", never an exception.
 */
export async function readForDownload(
  db: DB, resolve: BucketResolver, loadAuthority: AuthorityLoader, actorId: string, artifactId: string,
  now = new Date(), enabled: HarnessEnabled = envHarnessEnabled, signal?: AbortSignal,
  release?: (tx: DB, info: { kind: ArtifactKind; bytes: number }) => Promise<void>,
): Promise<Delivery> {
  // Requester-wide work first, so an unknown id and a known id take the same early path.
  const auth = await loadAuthority(actorId);
  const [row] = await db.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, artifactId));
  if (!row) return { ok: false, why: "not_found" };
  let manifest: StoredManifest;
  try {
    manifest = manifestOf(row);
  } catch {
    return { ok: false, why: "bad_manifest" };
  }
  const d = await decideDownload(db, auth, manifest, row.status, now.getTime(), enabled);
  if (!d.ok) return { ok: false, why: d.why };
  const bucket = resolve(row.bucket);
  if (!bucket) return { ok: false, why: "unavailable" };
  let bytes: Buffer | null;
  try {
    bytes = await bucket.get(row.storageKey, signal);
  } catch {
    return { ok: false, why: "unavailable" };
  }
  if (!bytes) return { ok: false, why: "not_found" };
  if (bytes.length !== row.bytes || createHash("sha256").update(bytes).digest("hex") !== row.sha256) return { ok: false, why: "unavailable" };
  const kind = row.kind as ArtifactKind;
  // Release gate: fresh authority, then one transaction that locks the row, re-decides, writes the audit and counts the egress.
  const auth2 = await loadAuthority(actorId);
  try {
    const out = await db.transaction(async (tx) => {
      const t = tx as unknown as DB;
      const [cur] = await tx.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, artifactId)).for("share");
      if (!cur) return { ok: false as const, why: "not_found" as const };
      const m2 = manifestOf(cur);
      const d2 = await decideDownload(t, auth2, m2, cur.status, Date.now(), enabled);
      if (!d2.ok) return { ok: false as const, why: d2.why };
      if (cur.sha256 !== row.sha256 || cur.storageKey !== row.storageKey) return { ok: false as const, why: "unavailable" as const };
      if (release) await release(t, { kind, bytes: bytes!.length });
      await tx.update(harnessArtifactBudget).set({ egressBytes: sql`${harnessArtifactBudget.egressBytes} + ${bytes!.length}` }).where(eq(harnessArtifactBudget.id, "global"));
      return { ok: true as const };
    });
    if (!out.ok) return out;
  } catch {
    return { ok: false, why: "unavailable" };
  }
  return { ok: true, bytes, kind, contentType: CONTENT_TYPES[kind], filename: genericFilename(row.id, row.kind), manifest };
}

/**
 * Purge handler (WP-02 registers it on its retention job). ONE state machine on the row: reserved|ready(expired) -> purge_pending
 * (lease token) -> deleted. A row that was FINALISED (upload confirmed) needs one confirmed delete. A row that never finalised may
 * still receive a late upload, so it needs TWO confirmed deletes at least LIMITS.settleMs apart (first pass stamps sweptAt) before the
 * tombstone releases the bytes; a failed or ambiguous delete anywhere leaves the row charged and pending. Tombstones are scrubbed.
 */
export async function purgeArtifacts(db: DB, resolve: BucketResolver, now = new Date(), batch = 50): Promise<{ purged: number; failed: number; skipped: number }> {
  const staleReserved = new Date(now.getTime() - 15 * 60_000);
  const eligible = sql`(
    (${harnessArtifacts.status} = 'purge_pending' and (${harnessArtifacts.leaseUntil} is null or ${harnessArtifacts.leaseUntil} < ${now}))
    or (${harnessArtifacts.status} = 'ready' and ${harnessArtifacts.expiresAt} < ${now})
    or (${harnessArtifacts.status} = 'reserved' and ${harnessArtifacts.createdAt} < ${staleReserved})
  )`;
  const rows = await db.select({ id: harnessArtifacts.id }).from(harnessArtifacts).where(eligible).limit(Math.min(batch, 200));
  let purged = 0, failed = 0, skipped = 0;
  for (const { id } of rows) {
    const token = randomUUID();
    const claimed = await db
      .update(harnessArtifacts)
      .set({ status: "purge_pending", leaseToken: token, leaseUntil: new Date(now.getTime() + LIMITS.leaseMs) })
      .where(and(eq(harnessArtifacts.id, id), eligible))
      .returning();
    if (!claimed.length) { skipped += 1; continue; } // another worker holds it
    const row = claimed[0];
    const bucket = resolve(row.bucket);
    if (!bucket) { failed += 1; continue; } // unknown storage identity: stays pending, bytes stay charged
    try {
      await bucket.delete(row.storageKey);
    } catch {
      failed += 1;
      continue;
    }
    if (!row.finalisedAt) {
      if (!row.sweptAt) {
        // First pass for an uncertain upload: remember it, keep the charge, release the lease so the next run does the second pass.
        await db.update(harnessArtifacts).set({ sweptAt: now, leaseToken: null, leaseUntil: null }).where(and(eq(harnessArtifacts.id, id), eq(harnessArtifacts.leaseToken, token)));
        skipped += 1;
        continue;
      }
      if (now.getTime() - row.sweptAt.getTime() < LIMITS.settleMs) {
        await db.update(harnessArtifacts).set({ leaseToken: null, leaseUntil: null }).where(and(eq(harnessArtifacts.id, id), eq(harnessArtifacts.leaseToken, token)));
        skipped += 1;
        continue;
      }
    }
    if (await tombstone(db, id, { status: "purge_pending", token }, now)) purged += 1;
    else skipped += 1;
  }
  return { purged, failed, skipped };
}

/** An already-finished effect (same run + input digest) for this owner, so a retry never renders or charges twice. */
export async function findByEffect(db: DB, effectKey: string, ownerActorId: string): Promise<ArtifactRef | null> {
  const [r] = await db.select().from(harnessArtifacts).where(and(eq(harnessArtifacts.effectKey, effectKey), eq(harnessArtifacts.ownerActorId, ownerActorId), eq(harnessArtifacts.status, "ready")));
  return r ? toRef(r) : null;
}
