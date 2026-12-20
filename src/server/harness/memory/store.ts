/**
 * Memory store (WP-12). Staff only: every function takes a freshly loaded Authority and refuses a student, a parent, an inactive account or
 * a role that lacks `assistant.use` (the harness never falls back to a coarse permission). Rules:
 *  - a write is committed only from a confirmed action (`actionId`) and never from a run that has seen untrusted content (`influenced`);
 *  - typed preferences replace the previous value visibly (the old row is retired with `superseded_by`, nothing is silently overwritten);
 *  - every row expires; retired rows are purged after RETIRED_KEEP_DAYS; a person can delete everything they stored;
 *  - search/recall predicates (owner or centre scope, active, unexpired) are applied in SQL before ranking, paging and snippets.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, gt, lt, or } from "drizzle-orm";
import type { DB } from "@/db";
import { harnessMemory } from "@/db/harness/memory";
import { audit } from "@/lib/audit";
import { authorizeEffect, type Authority } from "../core/contract";
import { CAPS, MEMORY_KEYS, PREF_LABEL, TTL, parseMemoryValue, type MemoryKey } from "./vocabulary";
import type { RenderableMemory } from "./render";

export const RETIRED_KEEP_DAYS = 30;
const DAY = 86_400_000;
const ADMIN_ROLES = new Set(["super_admin", "branch_admin"]);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const newMemoryId = () => `mem_${randomUUID()}`;

export type MemoryScope = "user" | "centre";
export type MemoryRow = typeof harnessMemory.$inferSelect;
export type MemoryView = RenderableMemory & { label: string; expiresAt: string; createdAt: string; mine: boolean };

/** Staff with the assistant permission only. Students and parents (and anything unknown) are denied. */
export const memoryAllowed = (auth: Authority | null | undefined): auth is Authority => authorizeEffect(auth ?? null, "assistant.use");
const toView = (r: MemoryRow, actor: string): MemoryView => ({
  id: r.id, scope: r.scope as MemoryScope, kind: r.kind as "pref" | "note", key: r.key, value: r.value,
  label: PREF_LABEL[(MEMORY_KEYS as readonly string[]).includes(r.key) ? (r.key as MemoryKey) : "note"],
  expiresAt: r.expiresAt.toISOString(), createdAt: r.createdAt.toISOString(), mine: r.ownerActor === actor,
});

export type MemoryInput = { scope: MemoryScope; key: string; value: string; ttlDays?: number };
export type MemoryChange = { scope: MemoryScope; key: MemoryKey; kind: "pref" | "note"; value: string; ttlDays: number; replaces?: { id: string; value: string } };
export type Checked = { ok: true; change: MemoryChange } | { ok: false; reason: string };

/** Validate everything about one proposed memory and describe exactly what would change. Reads only. */
export async function checkMemory(db: DB, auth: Authority | null, input: MemoryInput, now: Date): Promise<Checked> {
  if (!memoryAllowed(auth)) return { ok: false, reason: "Memory is available to staff only." };
  if (input.scope === "centre" && !ADMIN_ROLES.has(auth.role)) return { ok: false, reason: "Only an admin can save a setting for the whole centre." };
  if (!(MEMORY_KEYS as readonly string[]).includes(input.key)) return { ok: false, reason: "That is not something memory can hold." };
  const key = input.key as MemoryKey;
  const kind = key === "note" ? "note" : "pref";
  if (input.scope === "centre" && kind === "note") return { ok: false, reason: "Notes are personal; only preferences can be saved for the centre." };
  const v = parseMemoryValue(key, input.value);
  if (!v.ok) return { ok: false, reason: v.reason };
  const def = kind === "note" ? TTL.note : input.scope === "centre" ? TTL.prefCentre : TTL.prefUser;
  const ttlDays = Math.min(TTL.max, Math.max(1, Math.floor(input.ttlDays ?? def)));
  const ownerCond = input.scope === "user" ? eq(harnessMemory.ownerActor, auth.actorId) : undefined;
  const active = await db.select().from(harnessMemory).where(and(eq(harnessMemory.status, "active"), eq(harnessMemory.scope, input.scope), gt(harnessMemory.expiresAt, now), ownerCond));
  if (kind === "pref") {
    const old = active.find((r) => r.kind === "pref" && r.key === key);
    if (old && old.value === v.value) return { ok: false, reason: "That is already saved." };
    if (!old && active.filter((r) => r.kind === "pref").length >= (input.scope === "centre" ? CAPS.centreActive : CAPS.userActive)) return { ok: false, reason: "Memory is full. Remove something first." };
    return { ok: true, change: { scope: input.scope, key, kind, value: v.value, ttlDays, replaces: old ? { id: old.id, value: old.value } : undefined } };
  }
  if (active.filter((r) => r.kind === "note").length >= CAPS.userNotes) return { ok: false, reason: "You already have the maximum number of notes. Remove one first." };
  if (active.some((r) => r.kind === "note" && r.value === v.value)) return { ok: false, reason: "That note is already saved." };
  return { ok: true, change: { scope: input.scope, key, kind, value: v.value, ttlDays } };
}

export type CommitResult = { ok: true; id: string; replayed: boolean; replacedId?: string } | { ok: false; reason: string };
export type CommitCtx = { actionId: string; runId?: string; now: Date; ip?: string; /** The run has read untrusted content or is influenced by it. */ influenced?: boolean };

/** Writes one memory item from a CONFIRMED action. Idempotent on actionId; refuses an influenced run; re-validates inside the transaction. */
export async function commitMemory(db: DB, auth: Authority | null, input: MemoryInput, ctx: CommitCtx): Promise<CommitResult> {
  if (ctx.influenced) return { ok: false, reason: "Memory cannot be saved from a run that read uploaded or web content. Start a new request and say what to remember." };
  if (!memoryAllowed(auth)) return { ok: false, reason: "Memory is available to staff only." };
  if (!/^[\w:.-]{8,100}$/.test(ctx.actionId)) return { ok: false, reason: "A confirmed action is required." };
  try {
    return await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as DB;
      const [dupe] = await tx.select({ id: harnessMemory.id, owner: harnessMemory.ownerActor }).from(harnessMemory).where(eq(harnessMemory.actionId, ctx.actionId));
      if (dupe) return dupe.owner === auth.actorId ? { ok: true as const, id: dupe.id, replayed: true } : { ok: false as const, reason: "That confirmation belongs to someone else." };
      const c = await checkMemory(tx, auth, input, ctx.now);
      if (!c.ok) return c;
      const { change } = c;
      const id = newMemoryId();
      let replacedId: string | undefined;
      if (change.replaces) {
        await tx.update(harnessMemory).set({ status: "retired", retiredAt: ctx.now, retiredBy: auth.actorId, supersededBy: id }).where(and(eq(harnessMemory.id, change.replaces.id), eq(harnessMemory.status, "active")));
        replacedId = change.replaces.id;
      }
      await tx.insert(harnessMemory).values({
        id, scope: change.scope, ownerActor: auth.actorId, kind: change.kind, key: change.key, value: change.value, valueSha256: sha(change.value), actionId: ctx.actionId,
        sourceRunId: ctx.runId ?? null, createdAt: ctx.now, expiresAt: new Date(ctx.now.getTime() + change.ttlDays * DAY),
      });
      // The audit row holds ids, the key and the scope only: never the value.
      await audit(tx, { userId: auth.actorId, action: "harness.memory.save", entity: "harness_memory", entityId: id, details: { key: change.key, scope: change.scope, replaced: replacedId ?? null }, ip: ctx.ip });
      return { ok: true as const, id, replayed: false, replacedId };
    });
  } catch (e) {
    if ((e as { code?: string })?.code === "23505" || /unique|duplicate/i.test(String((e as Error)?.message))) return { ok: false, reason: "That changed at the same moment. Try again." };
    throw e;
  }
}

/** Memory this person may see: their own plus the centre's. Typed preferences only unless `includeNotes`. */
export async function listMemory(db: DB, auth: Authority | null, opts: { includeNotes?: boolean; now: Date }): Promise<MemoryView[]> {
  if (!memoryAllowed(auth)) return [];
  const rows = await db
    .select()
    .from(harnessMemory)
    .where(and(eq(harnessMemory.status, "active"), gt(harnessMemory.expiresAt, opts.now), or(eq(harnessMemory.scope, "centre"), and(eq(harnessMemory.scope, "user"), eq(harnessMemory.ownerActor, auth.actorId))), opts.includeNotes ? undefined : eq(harnessMemory.kind, "pref")))
    .orderBy(asc(harnessMemory.scope), asc(harnessMemory.key), asc(harnessMemory.createdAt));
  return rows.map((r) => toView(r, auth.actorId));
}

/** Retire one item (soft delete, kept RETIRED_KEEP_DAYS for audit). Own items always; centre items by an admin. */
export async function retireMemory(db: DB, auth: Authority | null, id: string, now: Date, ip?: string): Promise<{ ok: boolean; reason?: string }> {
  if (!memoryAllowed(auth)) return { ok: false, reason: "Memory is available to staff only." };
  if (!/^mem_[0-9a-f-]{36}$/.test(id)) return { ok: false, reason: "That item was not found." };
  const [r] = await db.select().from(harnessMemory).where(and(eq(harnessMemory.id, id), eq(harnessMemory.status, "active")));
  const allowed = r && (r.scope === "user" ? r.ownerActor === auth.actorId : ADMIN_ROLES.has(auth.role));
  if (!r || !allowed) return { ok: false, reason: "That item was not found." }; // same answer for "not yours" and "not there"
  const [u] = await db.update(harnessMemory).set({ status: "retired", retiredAt: now, retiredBy: auth.actorId }).where(and(eq(harnessMemory.id, id), eq(harnessMemory.status, "active"))).returning({ id: harnessMemory.id });
  if (!u) return { ok: false, reason: "That item was not found." };
  await audit(db, { userId: auth.actorId, action: "harness.memory.retire", entity: "harness_memory", entityId: id, details: { key: r.key, scope: r.scope }, ip });
  return { ok: true };
}

/** "Forget everything I stored": hard delete of this person's own rows (centre rows they created stay with the centre until retired). */
export async function deleteMyMemory(db: DB, auth: Authority | null, ip?: string): Promise<{ ok: boolean; deleted: number }> {
  if (!memoryAllowed(auth)) return { ok: false, deleted: 0 };
  const gone = await db.delete(harnessMemory).where(and(eq(harnessMemory.ownerActor, auth.actorId), eq(harnessMemory.scope, "user"))).returning({ id: harnessMemory.id });
  await audit(db, { userId: auth.actorId, action: "harness.memory.delete_mine", entity: "harness_memory", details: { deleted: gone.length }, ip });
  return { ok: true, deleted: gone.length };
}

/** Subject deletion / account removal: every row an actor owns, whatever its scope. Called by the retention job and account removal. */
export async function deleteActorMemory(db: DB, actorId: string): Promise<number> {
  return (await db.delete(harnessMemory).where(eq(harnessMemory.ownerActor, actorId)).returning({ id: harnessMemory.id })).length;
}

/** Retention: expired rows go; retired rows go after RETIRED_KEEP_DAYS. Idempotent. The single retention job calls this (WP-02 owns the registration). */
export async function purgeMemory(db: DB, now: Date): Promise<number> {
  const cut = new Date(now.getTime() - RETIRED_KEEP_DAYS * DAY);
  return (await db.delete(harnessMemory).where(or(lt(harnessMemory.expiresAt, now), and(eq(harnessMemory.status, "retired"), lt(harnessMemory.retiredAt, cut)))).returning({ id: harnessMemory.id })).length;
}

