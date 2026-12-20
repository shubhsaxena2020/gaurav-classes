import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { aiPendingActions, payments } from "@/db/schema";
import { audit, runVia } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { AI_OFF_MESSAGE, isAiEnabled } from "../service";
import { isUuid } from "../../access";
import type { Scope } from "../../scope";
import "../testgen/tool";
import { assertAiSwitches } from "./call";
import { authRevision, maskPreview, scrubPending } from "./lifecycle";
import { bindingFor } from "./bindings";
import { originProblem, resealOrigin, sealOrigin, type Origin, type OriginInput, type Provenance } from "./guard";
import { toolByName, type ExecResult, type PreviewLines, type ToolCtx } from "./tools";

/** A confirmation token lives this long. */
export const CONFIRM_TTL_MS = 10 * 60_000;

/** Stable JSON (sorted keys), so the same payload always hashes the same. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  // An undefined value is dropped, as JSON.stringify (and the jsonb column the payload is stored in) drops it, so the hash taken when the preview is made
  // equals the hash recomputed from the stored row at Confirm. (Inside an array JSON.stringify writes null for it, and so does the recursion below.)
  if (v && typeof v === "object") return `{${Object.keys(v as object).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}
export const payloadHash = (userId: string, tool: string, payload: unknown) => createHash("sha256").update(`${userId}\n${tool}\n${stable(payload)}`).digest("hex");

export { maskDigits, maskPreview, scrubPending, cancelAllPending } from "./lifecycle";

export type PendingCard = { type: "preview"; actionId: string; tool: string; preview: PreviewLines; expiresAt: string; /** where each value came from (field names and sources only), for the badges on the card */ provenance?: Provenance };

/** Writes that move money. A new one is not prepared while an earlier one of the same person is in an unknown state. */
const FINANCIAL_TOOLS = ["record_fee"];
/** Tools that call a model or other outside services for minutes: they cannot share a database transaction with their own confirmation. */
const OUTSIDE_TOOLS = ["generate_test"];
/** How long a card may sit in "running" before it counts as unknown and is reconciled. */
const RUNNING_GRACE_MS = 5 * 60_000;

/**
 * Settles cards left in "running" or "unknown" by an interrupted run. A payment card is settled from the ledger itself: the payment exists under its
 * idempotency key (confirmed, with the receipt) or it does not (failed). Returns true when something is still unresolved.
 */
export async function reconcileUnknown(db: DB, userId: string, now = new Date()): Promise<boolean> {
  const rows = await db.select().from(aiPendingActions).where(and(eq(aiPendingActions.userId, userId), inArray(aiPendingActions.tool, FINANCIAL_TOOLS), inArray(aiPendingActions.status, ["running", "unknown"])));
  let open = false;
  for (const r of rows) {
    const [pay] = await db.select({ id: payments.id, receiptNo: payments.receiptNo, amountPaise: payments.amountPaise }).from(payments).where(eq(payments.idempotencyKey, `ai-${r.id}`));
    if (pay) {
      await db.update(aiPendingActions).set({ status: "confirmed", result: { message: `Recorded the payment. Receipt ${pay.receiptNo}.`, link: { href: `/receipts/${pay.id}`, label: "Open receipt" } } }).where(eq(aiPendingActions.id, r.id));
      await scrubPending(db, userId, r.id);
    } else if (now.getTime() - r.createdAt.getTime() > RUNNING_GRACE_MS) {
      await db.update(aiPendingActions).set({ status: "failed", result: { error: "This did not finish and nothing was saved." } }).where(eq(aiPendingActions.id, r.id));
      await scrubPending(db, userId, r.id);
    } else open = true;
  }
  return open;
}

/** Stores a proposed write, bound to the turn, step and tool call that prepared it and to the live-object version it showed. Nothing is executed. */
export async function createPending(db: DB, scope: Scope, tool: string, payload: Record<string, unknown>, preview: PreviewLines, now = new Date(), origin?: OriginInput): Promise<PendingCard> {
  const expiresAt = new Date(now.getTime() + CONFIRM_TTL_MS);
  // A write that names a branch can only be prepared where the owner switched the assistant on for that branch.
  if (typeof payload.branchId === "string" && payload.branchId && !(await isAiEnabled(db, payload.branchId, "assistant"))) throw new UserError(AI_OFF_MESSAGE);
  if (FINANCIAL_TOOLS.includes(tool) && (await reconcileUnknown(db, scope.userId, now))) throw new UserError("An earlier payment from the assistant has not finished yet. Check the receipts list, then try again in a few minutes.");
  // A card with no origin could never be confirmed (Confirm refuses it), so refuse to make one.
  if (!origin) throw new Error("createPending needs the origin (turn, step, call, provenance) of the card");
  const [authRev, bound] = await Promise.all([authRevision(db, scope.userId), bindingFor(db, tool, payload, { lock: false })]);
  // The id is chosen here so the origin can be sealed to this very row (an origin copied onto another card does not verify).
  const id = randomUUID();
  const hash = payloadHash(scope.userId, tool, payload);
  const sealed = sealOrigin({ id, userId: scope.userId, tool, payloadHash: hash }, origin, bound.key);
  await db.insert(aiPendingActions).values({ id, userId: scope.userId, tool, payload, payloadHash: hash, preview, expiresAt, authRev, binding: bound.key, origin: sealed });
  return { type: "preview", actionId: id, tool, preview, expiresAt: expiresAt.toISOString(), provenance: origin.provenance };
}

export type ConfirmOutcome = { ok: true; result: ExecResult; replayed?: boolean } | { ok: false; error: string; /** the card, rebuilt from the live state, when what it showed has changed (confirm it again) */ refreshed?: PendingCard };

const NOT_VALID = "This confirmation is not valid.";
const NOT_BOUND = "This confirmation does not belong to the request it was prepared for, so nothing was done. Ask the assistant again.";
const WRITE_FAILED = "Something went wrong, so nothing was saved. Please try again.";
const storedResult = (r: unknown): ExecResult => {
  const o = (r ?? {}) as Partial<ExecResult>;
  return { message: typeof o.message === "string" && o.message ? o.message : "This was already done. Nothing was repeated.", link: o.link, kick: false };
};

/**
 * The single place an assistant write happens. A card is single-use and bound to what the person saw:
 *  1. the token belongs to this user, is pending, unexpired (checked against the database clock in the claim), and its payload still hashes to the preview;
 *  2. the person still holds the permission, the switches are on, and their access (role, branches, credential version) is the one the card was made under;
 *  3. in ONE transaction: the card row is locked, the live objects it showed are locked and re-fingerprinted (a change refreshes the card and stops),
 *     the business function runs with the acting user's own scope (audit rows "via ai_assistant"), and the stored result, the confirmation audit row and the
 *     personal-data scrub commit together with it. A failure rolls back all of it, so "nothing was saved" is always true, and a card that did commit is
 *     never reported as failed: a second Confirm (or a confirm whose reply was lost) returns the stored result instead of repeating anything.
 * Tools that run for minutes against outside services (OUTSIDE_TOOLS) cannot share a transaction: they are claimed as "running" first, and an interrupted
 * run stays "running" until reconciled.
 */
export async function confirmPending(db: DB, scope: Scope, id: string, opts: { ip?: string; now?: Date; llm?: ToolCtx["llm"] } = {}): Promise<ConfirmOutcome> {
  const now = opts.now ?? new Date();
  if (!isUuid(id)) return { ok: false, error: NOT_VALID };
  const [row] = await db.select().from(aiPendingActions).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.userId, scope.userId)));
  if (!row) return { ok: false, error: NOT_VALID };
  if (row.status === "confirmed") return { ok: true, result: storedResult(row.result), replayed: true };
  if (row.status !== "pending") return { ok: false, error: statusMessage(row.status) };
  if (row.expiresAt.getTime() <= now.getTime()) {
    await cancelRow(db, scope.userId, id);
    return { ok: false, error: "This confirmation expired (10 minutes). Ask the assistant again." };
  }
  if (row.payloadHash !== payloadHash(row.userId, row.tool, row.payload)) return { ok: false, error: "This confirmation does not match what was shown, so nothing was done." };
  // The card must still be the one that was prepared: its turn, step, tool call and object version, sealed to this row, from a run that read nothing untrusted.
  if (originProblem(row)) return { ok: false, error: NOT_BOUND };
  const tool = toolByName(row.tool);
  if (!tool || tool.kind !== "write" || !tool.execute) return { ok: false, error: "This action is no longer available." };
  if (!can(scope.role, tool.perm)) return { ok: false, error: new AuthzError().message };
  // The card was prepared under one access. A password reset, a role change, a branch change or a deactivation since then ends it.
  if (row.authRev !== (await authRevision(db, scope.userId))) {
    await cancelRow(db, scope.userId, id);
    return { ok: false, error: "Your access changed since this was prepared, so it was cancelled. Ask the assistant again." };
  }
  // The kill switch and the branch switch stop a card that was prepared before they were thrown. The token stays pending.
  // The hourly cap is not checked here: the preview is already shown and confirming it makes no model call.
  try {
    const payloadBranch = typeof (row.payload as Record<string, unknown>)?.branchId === "string" ? String((row.payload as Record<string, unknown>).branchId) : "";
    await assertAiSwitches(db, scope, "assistant", { branchId: payloadBranch || undefined });
  } catch (e) {
    if (e instanceof UserError) return { ok: false, error: e.message };
    throw e;
  }
  return OUTSIDE_TOOLS.includes(row.tool) ? confirmOutside(db, scope, row, tool, now, opts) : confirmAtomic(db, scope, row, tool, now, opts);
}

type Row = typeof aiPendingActions.$inferSelect;
type Tool = NonNullable<ReturnType<typeof toolByName>>;
type Opts = { ip?: string; llm?: ToolCtx["llm"] };

const statusMessage = (s: string) => (s === "cancelled" ? "This was cancelled." : s === "running" || s === "unknown" ? "This is still being processed or could not be confirmed. Check before trying again." : "This could not be completed earlier. Ask the assistant again.");

async function cancelRow(db: DB, userId: string, id: string) {
  await db.update(aiPendingActions).set({ status: "cancelled" }).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.status, "pending")));
  await scrubPending(db, userId, id);
}

/** Thrown inside the transaction to stop it and carry a message out (the transaction rolls back, nothing was written). */
class Stop extends Error {
  constructor(public outcome: ConfirmOutcome, public commit = false) {
    super("stop");
  }
}

async function confirmAtomic(db: DB, scope: Scope, row: Row, tool: Tool, now: Date, opts: Opts): Promise<ConfirmOutcome> {
  const id = row.id;
  let refreshed: ConfirmOutcome | null = null;
  try {
    const out = await db.transaction(async (rawTx): Promise<ConfirmOutcome> => {
      const tx = rawTx as unknown as DB;
      // The claim: lock the card row. The expiry is judged by the database clock, in the same statement that reads the status.
      const [locked] = await tx.select({ r: aiPendingActions, live: sql<boolean>`${aiPendingActions.expiresAt} > now()` }).from(aiPendingActions).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.userId, scope.userId))).for("update");
      if (!locked) return { ok: false, error: NOT_VALID };
      const cur = locked.r;
      if (cur.status === "confirmed") return { ok: true, result: storedResult(cur.result), replayed: true };
      if (cur.status !== "pending") return { ok: false, error: statusMessage(cur.status) };
      if (!locked.live) return { ok: false, error: "This confirmation expired (10 minutes). Ask the assistant again." };
      if (cur.payloadHash !== payloadHash(cur.userId, cur.tool, cur.payload)) return { ok: false, error: "This confirmation does not match what was shown, so nothing was done." };
      if (originProblem(cur)) return { ok: false, error: NOT_BOUND };
      const payload = cur.payload as Record<string, unknown>;
      // Lock the live objects the preview showed and compare. A change refreshes the card (committed) and does not run.
      const bound = await bindingFor(tx, cur.tool, payload, { lock: true });
      if (bound.gone) throw new Stop({ ok: false, error: `${bound.gone} Nothing was done.` });
      if (cur.binding && bound.key !== cur.binding) {
        const preview = bound.refresh ? bound.refresh(cur.preview as PreviewLines) : (cur.preview as PreviewLines);
        const origin = resealOrigin(cur, cur.origin as Origin, bound.key);
        await tx.update(aiPendingActions).set({ binding: bound.key, origin, preview, expiresAt: new Date(Date.now() + CONFIRM_TTL_MS) }).where(eq(aiPendingActions.id, id));
        const card: PendingCard = { type: "preview", actionId: id, tool: cur.tool, preview, expiresAt: new Date(Date.now() + CONFIRM_TTL_MS).toISOString(), provenance: origin.provenance };
        refreshed = { ok: false, error: "What this showed has changed since the preview, so nothing was done. The card now shows the current details: check them and confirm again.", refreshed: card };
        return refreshed;
      }
      const ctx: ToolCtx = { db: tx, scope, ip: opts.ip ?? "", now, actionId: id, llm: opts.llm };
      const result = await runVia("ai_assistant", () => tool.execute!(ctx, payload));
      await tx.update(aiPendingActions).set({ status: "confirmed", result }).where(eq(aiPendingActions.id, id));
      await audit(tx, { userId: scope.userId, userName: scope.userName, action: "ai.confirm", entity: "ai_pending_action", entityId: id, details: { tool: cur.tool, via: "ai_assistant" }, ip: opts.ip });
      await scrubPending(tx, scope.userId, id);
      return { ok: true, result };
    });
    if (!out.ok && !out.refreshed && /expired/.test(out.error)) await cancelRow(db, scope.userId, id);
    return out;
  } catch (e) {
    if (e instanceof Stop) return e.outcome;
    // The transaction rolled back, or (connection lost at commit) its outcome is unknown. The card row decides: it is only "confirmed" if the commit happened.
    if (e instanceof UserError || e instanceof AuthzError) {
      await markFailed(db, scope.userId, id, e.message);
      return { ok: false, error: e.message };
    }
    console.error("assistant action failed:", (e as Error)?.name ?? "unknown");
    let now2: Row | undefined;
    try {
      [now2] = await db.select().from(aiPendingActions).where(eq(aiPendingActions.id, id));
    } catch {
      return { ok: false, error: "We could not confirm whether this was saved. Check the receipts or the list before trying again." };
    }
    if (now2?.status === "confirmed") return { ok: true, result: storedResult(now2.result), replayed: true };
    await markFailed(db, scope.userId, id, WRITE_FAILED);
    return { ok: false, error: WRITE_FAILED };
  }
}

async function markFailed(db: DB, userId: string, id: string, message: string) {
  try {
    await db.update(aiPendingActions).set({ status: "failed", result: { error: message } }).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.status, "pending")));
    await scrubPending(db, userId, id);
  } catch {
    /* the card stays pending; a repeat Confirm re-runs under the same idempotency key */
  }
}

/** Two-phase path for tools that cannot share a transaction: claim as running (DB-time expiry), run, then record the result. */
async function confirmOutside(db: DB, scope: Scope, row: Row, tool: Tool, now: Date, opts: Opts): Promise<ConfirmOutcome> {
  const id = row.id;
  const claimed = await db.update(aiPendingActions).set({ status: "running" }).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.userId, scope.userId), eq(aiPendingActions.status, "pending"), sql`${aiPendingActions.expiresAt} > now()`)).returning({ id: aiPendingActions.id });
  if (!claimed.length) {
    const [cur] = await db.select().from(aiPendingActions).where(eq(aiPendingActions.id, id));
    if (cur?.status === "confirmed") return { ok: true, result: storedResult(cur.result), replayed: true };
    return { ok: false, error: cur?.status === "pending" ? "This confirmation expired (10 minutes). Ask the assistant again." : statusMessage(cur?.status ?? "failed") };
  }
  const ctx: ToolCtx = { db, scope, ip: opts.ip ?? "", now, actionId: id, llm: opts.llm };
  let result: ExecResult;
  try {
    result = await runVia("ai_assistant", () => tool.execute!(ctx, row.payload as Record<string, unknown>));
  } catch (e) {
    const message = e instanceof UserError || e instanceof AuthzError ? e.message : WRITE_FAILED;
    if (!(e instanceof UserError || e instanceof AuthzError)) console.error("assistant action failed:", (e as Error)?.name ?? "unknown");
    await db.update(aiPendingActions).set({ status: "failed", result: { error: message } }).where(eq(aiPendingActions.id, id));
    await scrubPending(db, scope.userId, id);
    return { ok: false, error: message };
  }
  try {
    await db.update(aiPendingActions).set({ status: "confirmed", result }).where(eq(aiPendingActions.id, id));
    await audit(db, { userId: scope.userId, userName: scope.userName, action: "ai.confirm", entity: "ai_pending_action", entityId: id, details: { tool: row.tool, via: "ai_assistant" }, ip: opts.ip });
    await scrubPending(db, scope.userId, id);
  } catch {
    /* the work is done and the card stays "running" until reconciled; the person is told the truth: it was saved */
  }
  return { ok: true, result };
}

export async function cancelPending(db: DB, scope: Scope, id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  const done = await db.update(aiPendingActions).set({ status: "cancelled" }).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.userId, scope.userId), eq(aiPendingActions.status, "pending"))).returning({ id: aiPendingActions.id });
  if (done.length) await scrubPending(db, scope.userId, id);
  return done.length > 0;
}

void maskPreview;
