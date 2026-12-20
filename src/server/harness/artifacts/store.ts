/**
 * Artifact store (Release 1: bytes live in Postgres). A file exists if and only if its row committed, so there is no upload to reconcile.
 *  - createArtifact (the ONLY way a file is written): renders the staged projection itself, then ONE transaction under the budget lock: deadline check, source recheck (fresh authority + live projection digest),
 *    quota checks, row insert with the bytes, counters, and a last deadline check before commit.
 *  - readForDownload: ONE repeatable-read transaction: session, authority, gate, row, decision, bytes, integrity and the audit write
 *    all see one snapshot and commit together.
 *  - purgeArtifacts: ONE transaction: expired rows become scrubbed tombstones and their bytes return to quota.
 */
import { createHash } from "node:crypto";
import { and, eq, getTableColumns, inArray, lt, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { harnessArtifactBudget, harnessArtifacts } from "@/db/harness/artifacts";
import { newArtifactId } from "../core/ids";
import { ArtifactManifestSchema, manifestProblems, type ArtifactRef } from "../core/contract";
import { decideDownload, envHarnessEnabled, sessionStillValid, type AuthorityFor, type DenyWhy, type HarnessEnabled } from "./acl";
import { CONTENT_TYPES, LIMITS, type ArtifactKind } from "./limits";
import { renderDocSpec } from "./render";
import { isOpsKind } from "../ops/kinds";
import { audienceFor, isStaged, projectionOf, type StagedManifest, type StoredManifest } from "./stage";

export class BudgetExhausted extends Error {
  constructor(readonly which: "retained" | "monthly" | "actor", msg: string) {
    super(msg);
  }
}
export class ArtifactCancelled extends Error {}
/** The source test, the author's rights or the gate changed between staging and saving: nothing was written. */
export class SourceChanged extends Error {
  constructor(readonly why: DenyWhy) {
    super(`the source changed before the file was saved (${why})`);
  }
}

export type SaveInput = {
  kind: ArtifactKind;
  /** Display name kept server-side only; scrubbed from the tombstone on purge. */
  name: string;
  /** Produced by `stageTestDocument` only. A hand-built object is refused at runtime. */
  manifest: StagedManifest;
  /** Stable key for one effect (run + input digest). A retry with the same key returns the existing artifact without a new charge. */
  effectKey?: string;
  signal?: AbortSignal;
  /** Absolute run deadline (epoch ms): checked under the reservation lock and again as the last statement before commit. */
  deadlineAt?: number;
  enabled?: HarnessEnabled;
};
/** Code-owned marking printed in every format. Callers cannot change or remove it. */
export function markingFor(m: Pick<StagedManifest, "sensitivity" | "contentKind">): string {
  if (isOpsKind(m.contentKind)) return "Gaurav Classes. Private and confidential. Reissued copy for authorised staff only; hand over only to the student or guardian.";
  const level = m.sensitivity === "D0" || m.sensitivity === "D1" ? "Internal" : "Private and confidential";
  const kind = m.contentKind === "key" ? " Answer key: teachers only." : "";
  return `Gaurav Classes. ${level}. Prepared by the assistant for authorised staff only; do not forward.${kind}`;
}

const pastDeadline = (i: Pick<SaveInput, "signal" | "deadlineAt">) => !!i.signal?.aborted || (i.deadlineAt !== undefined && Date.now() >= i.deadlineAt);

const periodKey = (d: Date) => `m:${d.toISOString().slice(0, 7)}`;

/** Every column except the file itself, so listings and decisions never pull the bytes. */
const { content: _content, ...META } = getTableColumns(harnessArtifacts);
void _content;
type Meta = Omit<typeof harnessArtifacts.$inferSelect, "content">;

/** Cheap read-only gate used BEFORE rendering: refuses early when the budget cannot possibly take another file. */
export async function assertRoom(db: DB, actorId: string, minBytes = 1): Promise<void> {
  const [b] = await db.select().from(harnessArtifactBudget).where(eq(harnessArtifactBudget.id, "global"));
  if (b && b.retainedBytes + minBytes > b.capBytes) throw new BudgetExhausted("retained", "The artifact storage budget is used up.");
  const [u] = await db.select({ used: sql<number>`coalesce(sum(${harnessArtifacts.bytes}), 0)::bigint` }).from(harnessArtifacts).where(and(eq(harnessArtifacts.ownerActorId, actorId), eq(harnessArtifacts.status, "ready")));
  if (Number(u.used) + minBytes > LIMITS.perActorBytes) throw new BudgetExhausted("actor", "Your artifact quota is used up.");
}

/** Remaining retained bytes and whether the alert threshold is crossed (for an owner-visible warning). */
export async function budgetStatus(db: DB): Promise<{ retainedBytes: number; capBytes: number; alert: boolean }> {
  const [b] = await db.select().from(harnessArtifactBudget).where(eq(harnessArtifactBudget.id, "global"));
  const retainedBytes = b?.retainedBytes ?? 0;
  const capBytes = b?.capBytes ?? LIMITS.retainedCapBytes;
  return { retainedBytes, capBytes, alert: retainedBytes >= capBytes * LIMITS.alertFraction };
}

const toRef = (r: Pick<Meta, "id" | "kind" | "bytes" | "name">): ArtifactRef => ({ artifactId: r.id, kind: r.kind as ArtifactKind, bytes: r.bytes, name: r.name });

/**
 * The only write path. Order: cancellation -> existing effect -> cheap budget gate -> serialised render of the SERVER projection the staged
 * manifest carries (no caller bytes or text are ever accepted) -> ONE transaction (lock, deadline, effect key, source recheck, quota,
 * insert, counters, deadline). Any failure rolls everything back: no row, no charge.
 */
export async function createArtifact(db: DB, authorityFor: AuthorityFor, raw: SaveInput, now = new Date()): Promise<ArtifactRef> {
  // Function-owned snapshot, taken before the first await: the caller's object is never read again, so replacing its manifest (or any field)
  // while this runs cannot make the rendered bytes, the authorisation and the stored row describe different things.
  const input: SaveInput = Object.freeze({ kind: raw.kind, name: raw.name, manifest: raw.manifest, effectKey: raw.effectKey, signal: raw.signal, deadlineAt: raw.deadlineAt, enabled: raw.enabled });
  if (!isStaged(input.manifest)) throw new Error("manifest must come from stageTestDocument");
  const projection = projectionOf(input.manifest);
  if (!projection) throw new Error("manifest must come from stageTestDocument");
  if (pastDeadline(input)) throw new ArtifactCancelled("cancelled before render");
  if (input.effectKey) {
    const done = await findByEffect(db, input.effectKey, input.manifest.ownerActorId);
    if (done) return done;
  }
  await assertRoom(db, input.manifest.ownerActorId);
  const { bytes } = await renderDocSpec(projection.spec, input.kind, audienceFor(input.manifest.contentKind), { marking: markingFor(input.manifest), signal: input.signal, deadlineAt: input.deadlineAt });
  if (pastDeadline(input)) throw new ArtifactCancelled("cancelled after render");
  return insertReady(db, authorityFor, input, bytes, now);
}

/** Module-private: bytes reach it only from the render above. */
async function insertReady(db: DB, authorityFor: AuthorityFor, input: SaveInput, bytes: Buffer, now: Date): Promise<ArtifactRef> {
  if (bytes.length === 0 || bytes.length > LIMITS.artifactBytes) throw new BudgetExhausted("retained", `artifact must be 1..${LIMITS.artifactBytes} bytes`);
  const id = newArtifactId();
  const m: StoredManifest = { ...input.manifest, artifactId: id };
  ArtifactManifestSchema.parse(m);
  const problems = manifestProblems(m, now.getTime());
  if (problems.length) throw new Error(`invalid manifest: ${problems.join("; ")}`);
  if (pastDeadline(input)) throw new ArtifactCancelled("cancelled before reservation");
  const n = bytes.length;
  const enabled = input.enabled ?? envHarnessEnabled;
  return db.transaction(async (t) => {
    const tx = t as unknown as DB;
    await tx.insert(harnessArtifactBudget).values({ id: "global", capBytes: LIMITS.retainedCapBytes, monthCapBytes: 0 }).onConflictDoNothing();
    const [g] = await tx.select().from(harnessArtifactBudget).where(eq(harnessArtifactBudget.id, "global")).for("update");
    if (pastDeadline(input)) throw new ArtifactCancelled("cancelled while waiting for the reservation");
    if (input.effectKey) {
      const [ex] = await tx.select(META).from(harnessArtifacts).where(and(eq(harnessArtifacts.effectKey, input.effectKey), eq(harnessArtifacts.status, "ready")));
      if (ex) {
        if (ex.ownerActorId !== m.ownerActorId) throw new Error("this effect belongs to another owner");
        return toRef(ex);
      }
    }
    // The file is stored only if the source it was rendered from is still the authorised source RIGHT NOW (same snapshot as the insert).
    const auth = await authorityFor(tx)(m.ownerActorId);
    const d = await decideDownload(tx, auth, m, "ready", now.getTime(), enabled);
    if (!d.ok) throw new SourceChanged(d.why);
    if (g.retainedBytes + n > g.capBytes) throw new BudgetExhausted("retained", "The artifact storage budget is used up. Delete or let old files expire, then retry.");
    // The accounting month comes from the server clock, never from a caller's timestamp (a late job cannot reopen an old month).
    const pk = periodKey(new Date());
    await tx.insert(harnessArtifactBudget).values({ id: pk, capBytes: LIMITS.monthlyCapBytes, monthCapBytes: LIMITS.monthlyCapBytes }).onConflictDoNothing();
    const [p] = await tx.select().from(harnessArtifactBudget).where(eq(harnessArtifactBudget.id, pk)).for("update");
    if (p.monthBytes + n > p.capBytes) throw new BudgetExhausted("monthly", "This month's artifact budget is used up.");
    const [u] = await tx.select({ used: sql<number>`coalesce(sum(${harnessArtifacts.bytes}), 0)::bigint` }).from(harnessArtifacts).where(and(eq(harnessArtifacts.ownerActorId, m.ownerActorId), eq(harnessArtifacts.status, "ready")));
    if (Number(u.used) + n > LIMITS.perActorBytes) throw new BudgetExhausted("actor", "Your artifact quota is used up.");
    const [row] = await tx
      .insert(harnessArtifacts)
      .values({
        id, ownerActorId: m.ownerActorId, runId: m.runId, purpose: m.purpose, sensitivity: m.sensitivity, acl: m.acl, tainted: m.tainted, requires: m.requires,
        kind: input.kind, name: input.name.slice(0, 120), bytes: n, sha256: createHash("sha256").update(bytes).digest("hex"), content: bytes,
        status: "ready", sourcePerm: m.sourcePerm, contentKind: m.contentKind, sourceKind: m.sourceKind, sourceId: m.sourceId, sourceStamp: m.sourceStamp,
        effectKey: input.effectKey ?? null, createdAt: now, expiresAt: new Date(m.expiresAt),
      })
      .returning(META);
    await tx.update(harnessArtifactBudget).set({ retainedBytes: g.retainedBytes + n, updatedAt: now }).where(eq(harnessArtifactBudget.id, "global"));
    await tx.update(harnessArtifactBudget).set({ monthBytes: p.monthBytes + n, updatedAt: now }).where(eq(harnessArtifactBudget.id, pk));
    // Last statement before commit: a cancelled or expired run rolls the whole save back.
    if (pastDeadline(input)) throw new ArtifactCancelled("cancelled before the file was finalised");
    return toRef(row);
  });
}

export type Delivery = { ok: true; bytes: Buffer; kind: ArtifactKind; contentType: string; filename: string; manifest: StoredManifest } | { ok: false; why: DenyWhy };

/** Generic object name: never the user-visible title (no PII, no header injection). */
export const genericFilename = (artifactId: string, kind: string): string => `document-${artifactId.slice(4, 12)}.${kind}`;

export function manifestOf(row: Meta): StoredManifest {
  const isTest = row.sourceKind === "test" && (row.contentKind === "paper" || row.contentKind === "key");
  const isOps = row.sourceKind === "ops" && isOpsKind(row.contentKind);
  if (!row.sourceId || (!isTest && !isOps)) throw new Error("not a known document");
  return { ...ArtifactManifestSchema.parse({ artifactId: row.id, ownerActorId: row.ownerActorId, runId: row.runId, purpose: row.purpose, sensitivity: row.sensitivity, acl: row.acl, tainted: row.tainted, requires: row.requires, expiresAt: row.expiresAt.toISOString() }), sourcePerm: row.sourcePerm, contentKind: row.contentKind as StoredManifest["contentKind"], sourceKind: row.sourceKind as "test" | "ops", sourceId: row.sourceId, sourceStamp: row.sourceStamp ?? "" };
}

export type ReadOptions = {
  enabled?: HarnessEnabled;
  /** The signed-in session that made the request. Validated on the release transaction itself. */
  session?: { id: string; userId: string; version: number };
  /** Runs on the release transaction (the audit write): a failure rolls the release back, so a file never leaves without its record. */
  release?: (tx: DB, info: { kind: ArtifactKind; bytes: number }) => Promise<void>;
};

/**
 * Authorise and release in ONE repeatable-read transaction: the session, the account's authority, the gate, the row, every live object
 * right, the source digest, the byte integrity and the audit write all see ONE snapshot and commit together. Any data problem is
 * "unavailable", never an exception.
 */
export async function readForDownload(db: DB, authorityFor: AuthorityFor, actorId: string, artifactId: string, o: ReadOptions = {}): Promise<Delivery> {
  try {
    return await db.transaction(async (t): Promise<Delivery> => {
      const tx = t as unknown as DB;
      // The expiry clock is the DATABASE's, read after this transaction owns a connection (a request that waited for one cannot decide on a stale clock).
      const [{ t: dbNow }] = await tx.select({ t: sql<Date>`clock_timestamp()` }).from(sql`(select 1) as one`);
      if (o.session && !(await sessionStillValid(tx, o.session))) return { ok: false, why: "session" };
      const auth = await authorityFor(tx)(actorId);
      const [row] = await tx.select(META).from(harnessArtifacts).where(eq(harnessArtifacts.id, artifactId));
      if (!row) return { ok: false, why: "not_found" };
      let manifest: StoredManifest;
      try {
        manifest = manifestOf(row);
      } catch {
        return { ok: false, why: "bad_manifest" };
      }
      const d = await decideDownload(tx, auth, manifest, row.status, new Date(dbNow).getTime(), o.enabled ?? envHarnessEnabled);
      if (!d.ok) return { ok: false, why: d.why };
      // Expiry is re-checked in the SAME statement that reads the bytes, against the database clock at that instant.
      const [c] = await tx.select({ content: harnessArtifacts.content }).from(harnessArtifacts).where(and(eq(harnessArtifacts.id, artifactId), eq(harnessArtifacts.status, "ready"), sql`${harnessArtifacts.expiresAt} > clock_timestamp()`));
      if (!c) return { ok: false, why: "expired" };
      const bytes = c.content;
      if (!bytes || bytes.length !== row.bytes || createHash("sha256").update(bytes).digest("hex") !== row.sha256) return { ok: false, why: "unavailable" };
      const kind = row.kind as ArtifactKind;
      if (o.release) await o.release(tx, { kind, bytes: bytes.length });
      return { ok: true, bytes, kind, contentType: CONTENT_TYPES[kind], filename: genericFilename(row.id, row.kind), manifest };
    }, { isolationLevel: "repeatable read" });
  } catch {
    return { ok: false, why: "unavailable" };
  }
}

/**
 * Purge handler (WP-02 registers it on its retention job). ONE transaction: expired ready rows become scrubbed tombstones (no content, no
 * ACL, no source, no names) and their bytes return to quota. Rows already locked by another worker are skipped.
 */
export async function purgeArtifacts(db: DB, now = new Date(), batch = 50): Promise<{ purged: number }> {
  return db.transaction(async (tx) => {
    await tx.select().from(harnessArtifactBudget).where(eq(harnessArtifactBudget.id, "global")).for("update");
    const due = await tx.select({ id: harnessArtifacts.id, bytes: harnessArtifacts.bytes }).from(harnessArtifacts)
      .where(and(eq(harnessArtifacts.status, "ready"), lt(harnessArtifacts.expiresAt, now))).limit(Math.min(batch, 200)).for("update", { skipLocked: true });
    if (!due.length) return { purged: 0 };
    await tx.update(harnessArtifacts)
      .set({ status: "deleted", deletedAt: now, content: Buffer.alloc(0), name: "", acl: {}, requires: [], sha256: "", runId: "", purpose: "", sourcePerm: "", sourceKind: null, sourceId: null, sourceStamp: null, effectKey: null })
      .where(inArray(harnessArtifacts.id, due.map((r) => r.id)));
    const freed = due.reduce((n, r) => n + r.bytes, 0);
    await tx.update(harnessArtifactBudget).set({ retainedBytes: sql`greatest(${harnessArtifactBudget.retainedBytes} - ${freed}, 0)`, updatedAt: now }).where(eq(harnessArtifactBudget.id, "global"));
    return { purged: due.length };
  });
}

/** An already-finished effect (same run + input digest) for this owner, so a retry never renders or charges twice. */
export async function findByEffect(db: DB, effectKey: string, ownerActorId: string): Promise<ArtifactRef | null> {
  const [r] = await db.select(META).from(harnessArtifacts).where(and(eq(harnessArtifacts.effectKey, effectKey), eq(harnessArtifacts.ownerActorId, ownerActorId), eq(harnessArtifacts.status, "ready")));
  return r ? toRef(r) : null;
}
