import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { aiPendingActions, aiSwitches, payments, users } from "@/db/schema";
import { audit, runVia } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { AI_OFF_MESSAGE, isAiEnabled } from "../service";
import { AI_SWITCH_LOCK } from "../switch-lock";
import { isUuid } from "../../access";
import { loadAuthedUser } from "../../auth-core";
import { makeScope, type Scope } from "../../scope";
import "../testgen/tool";
import { assertAiSwitches } from "./call";
import { authRevision, ledgerFor, maskPreview, OUTSIDE_TOOLS, reconcileStaleGenerations, scrubPending, UNVERIFIABLE_PAYMENT } from "./lifecycle";
import { bindingFor, type Bound } from "./bindings";
import { badgesOf, originProblem, provenanceProblem, resealOrigin, sealOrigin, type FieldSource, type Origin, type OriginInput, type Provenance } from "./guard";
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

export type PendingCard = { type: "preview"; actionId: string; /** a card closed because its payment was already recorded: what to show instead of Confirm */ closed?: { message: string; link?: { href: string; label: string } }; tool: string; preview: PreviewLines; expiresAt: string; /** where each value came from (field names and sources only), for the badges on the card */ provenance?: Provenance; /** the revision of this preview: Confirm must send the one of the card it shows. It changes every time the card is refreshed. */ rev: string };

/** Writes that move money. A new one is not prepared while an earlier one of the same person is in an unknown state. */
const FINANCIAL_TOOLS = ["record_fee"];
/** How long a card may sit in "running" before it counts as unknown and is reconciled. */
const RUNNING_GRACE_SQL = "5 minutes";
/** Open payment cards looked at in one pass; more than this and the answer is "still open" (a new payment waits). */
const RECONCILE_MAX = 50;

/**
 * Settles payment cards left in "running" or "unknown" by an interrupted run. A card is settled from the ledger itself: a payment under its idempotency key that is
 * really this card's (same enrolment, amount, mode and branch, see ledgerFor) is its receipt; none, or one that is not this card's, means nothing was saved under it.
 * Bounded (one query of minimal columns, at most RECONCILE_MAX cards). Returns true when something is still unresolved. Generation cards are not handled here
 * (reconcileStaleGenerations): a fee preview never depends on them.
 */
export async function reconcileUnknown(db: DB, userId: string, _now = new Date()): Promise<boolean> {
  const rows = await db.select({ id: aiPendingActions.id, pastGrace: sql<boolean>`${aiPendingActions.createdAt} < now() - ${RUNNING_GRACE_SQL}::interval`, payload: aiPendingActions.payload, hasOrigin: sql<boolean>`${aiPendingActions.origin} is not null` }).from(aiPendingActions).where(and(eq(aiPendingActions.userId, userId), inArray(aiPendingActions.tool, FINANCIAL_TOOLS), inArray(aiPendingActions.status, ["running", "unknown"]))).orderBy(asc(aiPendingActions.createdAt)).limit(RECONCILE_MAX + 1);
  let open = rows.length > RECONCILE_MAX;
  for (const r of rows.slice(0, RECONCILE_MAX)) {
    const l = await ledgerFor(db, r.id, r.payload);
    if (l.state === "match") {
      // Through the one writer of "confirmed" (it needs an origin), never a direct update.
      if (await advanceCard(db, r.id, { status: "confirmed", result: { message: `Recorded the payment. Receipt ${l.pay.receiptNo}.`, link: { href: `/receipts/${l.pay.id}`, label: "Open receipt" } } }, ["running", "unknown"])) await scrubPending(db, userId, r.id);
      else if (!r.hasOrigin) {
        // A card with no origin (an earlier version made it, or it was scrubbed) can never be confirmed, but its payment exists: close it as cancelled (not confirmed),
        // keeping the receipt in its result so Confirm and the chat history can show it, so it does not block new payment previews for ever. Guarded to originless, still-open rows only.
        const closed = await db.update(aiPendingActions).set({ status: "cancelled", result: { message: `This payment was already recorded by an earlier version of the assistant. Receipt ${l.pay.receiptNo}.`, link: { href: `/receipts/${l.pay.id}`, label: "Open receipt" }, branchId: l.pay.branchId } }).where(and(eq(aiPendingActions.id, r.id), inArray(aiPendingActions.status, ["running", "unknown"]), isNull(aiPendingActions.origin))).returning({ id: aiPendingActions.id });
        if (closed.length) await scrubPending(db, userId, r.id);
        else open = true;
      } else open = true;
    } else if (l.state === "unverifiable") {
      // Something holds this card's key but the card has no details left to compare it with: never called its receipt, and never left blocking.
      const closed = await db.update(aiPendingActions).set({ status: "cancelled", result: { error: UNVERIFIABLE_PAYMENT } }).where(and(eq(aiPendingActions.id, r.id), inArray(aiPendingActions.status, ["running", "unknown"]))).returning({ id: aiPendingActions.id });
      if (closed.length) await scrubPending(db, userId, r.id);
      else open = true;
    } else if (r.pastGrace) {
      await db.update(aiPendingActions).set({ status: "failed", result: { error: "This did not finish and nothing was saved." } }).where(and(eq(aiPendingActions.id, r.id), inArray(aiPendingActions.status, ["running", "unknown"])));
      await scrubPending(db, userId, r.id);
    } else open = true;
  }
  return open;
}

type Row = typeof aiPendingActions.$inferSelect;
type Tool = NonNullable<ReturnType<typeof toolByName>>;
type Opts = { ip?: string; llm?: ToolCtx["llm"] };
type Outside = { tool: Tool; payload: Record<string, unknown>; name: string; /** the access revision the card was prepared under */ authRev: string; /** the branch the run writes to */ branchId: string | null | undefined };

/** The card as it stands in the database now (what a stale submission gets back). */
export function cardOfRow(row: Row): PendingCard {
  const o = (row.origin ?? {}) as Partial<Origin>;
  return { type: "preview", actionId: row.id, tool: row.tool, preview: row.preview as PreviewLines, expiresAt: row.expiresAt.toISOString(), provenance: provenanceProblem(o.provenance) ? undefined : o.provenance, rev: typeof o.rev === "string" ? o.rev : "" };
}

/**
 * The access this person holds RIGHT NOW, read inside the transaction with their user row locked (FOR SHARE): a role change, deactivation or password
 * reset commits before this read or waits until this transaction ends, so the decision and the write see the same authority. The request's scope is
 * only a claim: it must not be broader than what the database says. Returns the access revision, or null when the claim no longer holds.
 */
async function authorityNow(tx: DB, request: Scope): Promise<string | null> {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, request.userId)).for("share");
  const u = await loadAuthedUser(tx, request.userId);
  if (!u) return null;
  const fresh = makeScope(u);
  if (fresh.role !== request.role) return null;
  if (!fresh.all && (request.all || request.branchIds.some((b) => !fresh.branchIds.includes(b)))) return null;
  return authRevision(tx, request.userId);
}

/**
 * Ordered with setSwitch and branch (de)activation by a shared advisory lock: a switch row inserted, or a branch deactivated, by a transaction that
 * committed first is visible afterwards, and one that comes later waits until this transaction ends (a row lock alone cannot lock a row that does not exist yet).
 * LOCK ORDER: this lock is always taken BEFORE any row lock (the card, the user, the batch, the switch rows), so the three-way wait between this lock and row locks cannot form.
 */
const lockSwitches = (tx: DB) => tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext(${AI_SWITCH_LOCK}))`);

/** The kill switch and the switch of the branch the write really touches, read with the switch row locked so a switch-off and a commit are ordered. */
async function switchProblem(tx: DB, scope: Scope, branchId: string | null | undefined): Promise<string | null> {
  try {
    await lockSwitches(tx); // already held when the caller took it first (re-entrant)
    // A write with no single branch (a notice to everyone) holds every branch's switch row, so the last branch cannot be switched off between this check and the commit.
    await tx.select({ b: aiSwitches.branchId }).from(aiSwitches).where(branchId ? and(eq(aiSwitches.branchId, branchId), eq(aiSwitches.feature, "assistant")) : eq(aiSwitches.feature, "assistant")).for("share");
    await assertAiSwitches(tx, scope, "assistant", { branchId: branchId || undefined });
    return null;
  } catch (e) {
    if (e instanceof UserError) return e.message;
    throw e;
  }
}

/**
 * Stores a proposed write, bound to the turn, step and call that prepared it and to the live-object state it shows. The preview that is stored is rebuilt
 * from the SAME locked snapshot the fingerprint is taken from, so the card never shows one state and attests to another. Nothing is executed.
 */
export async function createPending(db: DB, scope: Scope, tool: string, payload: Record<string, unknown>, preview: PreviewLines, now = new Date(), origin?: OriginInput): Promise<PendingCard> {
  const expiresAt = new Date(now.getTime() + CONFIRM_TTL_MS);
  if (FINANCIAL_TOOLS.includes(tool) && (await reconcileUnknown(db, scope.userId, now))) throw new UserError("An earlier payment from the assistant has not finished yet. Check the receipts list, then try again in a few minutes.");
  // A stale generation never blocks anything and a failure here is logged, not raised: only a generation preview bothers with it (the daily job does the rest).
  if (OUTSIDE_TOOLS.includes(tool)) await reconcileStaleGenerations(db, scope.userId);
  // A card with no origin could never be confirmed (Confirm refuses it), so refuse to make one.
  if (!origin) throw new Error("createPending needs the origin (turn, step, call, provenance) of the card");
  const t = toolByName(tool);
  if (!t || t.kind !== "write") throw new UserError("This action cannot be prepared by the assistant.");
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    // The access the card is stored under is the access the preparation really ran with: read now, under the user's row lock, and compared with the scope used.
    const authRev = await authorityNow(tx, scope);
    if (authRev === null) throw new UserError("Your access changed while this was being prepared. Ask the assistant again.");
    if (!can(scope.role, t.perm)) throw new AuthzError();
    const bound = await bindingFor(tx, tool, payload, { lock: true, scope });
    if (bound.unbound) throw new UserError("This action cannot be prepared by the assistant.");
    if (bound.gone) throw new UserError(bound.gone);
    if (bound.problem) throw new UserError(bound.problem);
    // A write is only prepared where the owner switched the assistant on for the branch it really touches (derived from the target, not from the payload).
    if (bound.branchId && !(await isAiEnabled(tx, bound.branchId, "assistant"))) throw new UserError(AI_OFF_MESSAGE);
    const shown = bound.render ? bound.render(preview) : preview;
    // The id is chosen here so the origin can be sealed to this very row (an origin copied onto another card does not verify).
    const id = randomUUID();
    const hash = payloadHash(scope.userId, tool, payload);
    const sealed = sealOrigin({ id, userId: scope.userId, tool, payloadHash: hash, preview: shown }, origin, bound.key);
    await tx.insert(aiPendingActions).values({ id, userId: scope.userId, tool, payload, payloadHash: hash, preview: shown, expiresAt, authRev, binding: bound.key, origin: sealed });
    return { type: "preview", actionId: id, tool, preview: shown, expiresAt: expiresAt.toISOString(), provenance: origin.provenance, rev: sealed.rev } as PendingCard;
  });
}

export type ConfirmOutcome = { ok: true; result: ExecResult; replayed?: boolean } | { ok: false; error: string; /** the receipt, for a card that was closed because its payment was already recorded */ link?: { href: string; label: string }; /** the card, rebuilt from the live state, when what it showed has changed (confirm it again) */ refreshed?: PendingCard };

const NOT_VALID = "This confirmation is not valid.";
const RETIRED = "This card can no longer be confirmed: it was prepared by an earlier version of the assistant or no longer matches what was prepared. It was cancelled and nothing was done. Ask the assistant again.";
const WRITE_FAILED = "Something went wrong, so nothing was saved. Please try again.";
const CHANGED = "What this showed has changed since the preview, so nothing was done. The card now shows the current details: check them and confirm again.";
const STALE = "This card is out of date: it has been updated since you opened it, so nothing was done. The card now shows the current details: check them and confirm again.";
const UNSETTLED = "This ran and its work was saved, but the card could not be marked done. Check the tests list and do not repeat it.";
const ACCESS_CHANGED = "Your access changed since this was prepared, so it was cancelled. Ask the assistant again.";
const storedResult = (r: unknown): ExecResult => {
  const o = (r ?? {}) as Partial<ExecResult>;
  return { message: typeof o.message === "string" && o.message ? o.message : GENERIC_DONE, link: o.link, kick: false };
};

/**
 * The single place an assistant write happens. A card is single-use and bound to what the person saw:
 *  1. the token belongs to this user, is pending, unexpired (checked against the database clock in the claim), and its payload still hashes to the preview;
 *  2. the person still holds the permission, the switches are on, and their access (role, branches, credential version) is the one the card was made under;
 *  3. in ONE transaction: the card row is locked, the access and the switches are read again under that lock, the card's revision token must be the one the
 *     person's card shows, the live objects it showed are locked and re-fingerprinted (a change refreshes the card, rotates its revision and stops), the
 *     business function runs with the acting user's own scope (audit rows "via ai_assistant"), and the stored result, the confirmation audit row and the
 *     personal-data scrub commit together with it. A failure rolls back all of it, so "nothing was saved" is always true, and a card that did commit is
 *     never reported as failed: a second Confirm (or a confirm whose reply was lost) returns the stored result instead of repeating anything.
 * Everything before the lock is a preliminary read; the decision is made again under the lock. Tools that run for minutes against outside services
 * (OUTSIDE_TOOLS) cannot share a transaction: they are validated and claimed as "running" in a short transaction first, and an interrupted run stays
 * "running" until reconciled.
 */
export async function confirmPending(db: DB, scope: Scope, id: string, opts: { /** the revision token of the card the person is looking at */ rev: string; ip?: string; now?: Date; llm?: ToolCtx["llm"] }): Promise<ConfirmOutcome> {
  const now = opts.now ?? new Date();
  if (!isUuid(id)) return { ok: false, error: NOT_VALID };
  const [row] = await db.select().from(aiPendingActions).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.userId, scope.userId)));
  if (!row) return { ok: false, error: NOT_VALID };
  if (row.status === "confirmed") return confirmedReplay(db, scope, row);
  if (row.status !== "pending") return statusOutcome(db, scope, row);
  if (row.expiresAt.getTime() <= now.getTime()) {
    await cancelRow(db, scope.userId, id);
    return { ok: false, error: "This confirmation expired (10 minutes). Ask the assistant again." };
  }
  if (row.payloadHash !== payloadHash(row.userId, row.tool, row.payload)) return { ok: false, error: "This confirmation does not match what was shown, so nothing was done." };
  // The card must still be the one that was prepared: its turn, step, call and object version, sealed to this row, from a run that read nothing untrusted.
  // A card that can never verify (made by an older version, or altered) is retired here, so it does not stay open with a Confirm button that cannot work.
  if (originProblem(row)) {
    await cancelRow(db, scope.userId, id);
    return { ok: false, error: RETIRED };
  }
  const tool = toolByName(row.tool);
  if (!tool || tool.kind !== "write" || !tool.execute) return { ok: false, error: "This action is no longer available." };
  if (!can(scope.role, tool.perm)) return { ok: false, error: new AuthzError().message };
  // The card was prepared under one access. A password reset, a role change, a branch change or a deactivation since then ends it.
  if (row.authRev !== (await authRevision(db, scope.userId))) {
    await cancelRow(db, scope.userId, id);
    return { ok: false, error: ACCESS_CHANGED };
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
  return confirmLocked(db, scope, id, opts.rev, now, opts);
}

/**
 * What may this person learn about a receipt a card carries, RIGHT NOW? Read from the database, never from the request's claim, and the ONE gate every path that returns
 * receipt metadata goes through (confirmed replay, cancelled card, transaction-error recovery, chat history): "perm" is the live fee permission, "branch" is whether the
 * receipt's branch is one they may use (mirrors the receipt page, `getReceipt`: the payment's branch against their branches; an all-branch user sees any). The receipt's branch is
 * the one stored on the card's result, or else the one of the payment the result's link points at; a receipt whose branch cannot be found is shown only to an all-branch user.
 * A card with no receipt in its result needs no branch.
 */
export async function receiptAccess(db: DB, userId: string, row: { tool: string; result: unknown }): Promise<{ perm: boolean; branch: boolean }> {
  const tool = toolByName(row.tool);
  if (!tool) return { perm: false, branch: false };
  const u = await loadAuthedUser(db, userId);
  if (!u) return { perm: false, branch: false };
  const fresh = makeScope(u);
  if (!can(fresh.role, tool.perm)) return { perm: false, branch: false };
  const res = (row.result ?? {}) as { branchId?: unknown; link?: { href?: unknown } };
  const href = typeof res.link?.href === "string" ? res.link.href : "";
  if (!href && typeof res.branchId !== "string") return { perm: true, branch: true }; // nothing about a receipt in it
  if (fresh.all) return { perm: true, branch: true };
  let branchId = typeof res.branchId === "string" ? res.branchId : null;
  if (!branchId) {
    const id = /^\/receipts\/([0-9a-f-]{36})$/i.exec(href)?.[1];
    if (id) branchId = (await db.select({ b: payments.branchId }).from(payments).where(eq(payments.id, id)))[0]?.b ?? null;
  }
  return { perm: true, branch: !!branchId && fresh.branchIds.includes(branchId) };
}
/** May this person see the receipt (number, link, amount, student) a card carries? Both the live fee permission and the receipt's branch. */
export const mayViewReceipt = async (db: DB, userId: string, row: { tool: string; result: unknown }, _needBranch = true): Promise<boolean> => {
  const a = await receiptAccess(db, userId, row);
  return a.perm && a.branch;
};

const GENERIC_DONE = "This was already done. Nothing was repeated.";
/** A replay of a card that already ran: its stored result (with the receipt link) goes only to someone who may still collect fees AND use the receipt's branch. With the branch gone it is the plain "already done" (no student, amount, number or link); with the permission gone, a refusal. */
async function confirmedReplay(db: DB, scope: Scope, row: Row): Promise<ConfirmOutcome> {
  const a = await receiptAccess(db, scope.userId, row);
  if (!a.perm) return { ok: false, error: new AuthzError().message };
  if (!a.branch) return { ok: true, result: { message: GENERIC_DONE, kick: false }, replayed: true };
  return { ok: true, result: storedResult(row.result), replayed: true };
}

/**
 * What a person is told about a card that is no longer pending. A card closed because its payment already exists says so with the receipt and its link, but only
 * to someone who may view fees for that receipt's branch now (the live permission and branch are checked BEFORE any receipt metadata is returned; otherwise they get
 * the plain "cancelled"). A card closed with a warning (a payment could not be matched to it) shows that warning, which names no receipt.
 */
async function statusOutcome(db: DB, scope: Scope, row: { tool: string; status: string; result: unknown }): Promise<{ ok: false; error: string; link?: { href: string; label: string } }> {
  const r = (row.result ?? {}) as { message?: unknown; error?: unknown; link?: { href?: unknown; label?: unknown } };
  if (row.status === "cancelled" && typeof r.message === "string" && r.message) {
    if (!(await mayViewReceipt(db, scope.userId, row))) return { ok: false, error: statusMessage(row.status) };
    return { ok: false, error: r.message, link: typeof r.link?.href === "string" ? { href: r.link.href, label: typeof r.link.label === "string" ? r.link.label : "Open receipt" } : undefined };
  }
  if (row.status === "cancelled" && typeof r.error === "string" && r.error) return { ok: false, error: r.error };
  return { ok: false, error: statusMessage(row.status) };
}
const statusMessage = (s: string) => (s === "cancelled" ? "This was cancelled." : s === "running" || s === "unknown" ? "This is still being processed or could not be confirmed. Check before trying again." : "This could not be completed earlier. Ask the assistant again.");

/** Cancel and scrub in ONE transaction: a scrub that fails leaves the card pending (and retried), never cancelled with its payload intact. */
async function cancelRow(db: DB, userId: string, id: string) {
  await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.update(aiPendingActions).set({ status: "cancelled" }).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.status, "pending")));
    await scrubPending(tx, userId, id);
  });
}

/**
 * The only writer of "running" and "confirmed" (from "pending", or from "running"/"unknown" when a run or a payment is settled), and it refuses a card with no origin at the SQL level (rollout guard): even a code path that
 * skipped originProblem cannot confirm a card that an earlier version made. Returns false (nothing changed) for such a card or one that is no longer pending.
 */
export async function advanceCard(tx: DB, id: string, to: { status: "running" | "confirmed"; result: unknown }, from: Row["status"][] = ["pending"]): Promise<boolean> {
  const done = await tx.update(aiPendingActions).set(to).where(and(eq(aiPendingActions.id, id), inArray(aiPendingActions.status, from), isNotNull(aiPendingActions.origin))).returning({ id: aiPendingActions.id });
  return done.length === 1;
}

/** The claim marker of a run that outlives its transaction: the token of this request and the claim time written by the DATABASE clock, so the stale-run cutoff (also the database clock) never compares two clocks. */
const claimResult = (claim: string) => sql`jsonb_build_object('claim', ${claim}::text, 'claimedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`;

type Locked = { stop: ConfirmOutcome } | { cur: Row; tool: Tool; payload: Record<string, unknown>; bound: Bound };

/**
 * The decision, made with the card row locked: the row's own status, expiry, seal and revision; the executor and target re-resolved from THIS row (not from
 * the earlier read); the person's authority and the branch switch read again; the live objects locked and fingerprinted. Anything that stops the write
 * returns a `stop` outcome (the transaction then commits only what it already did, for example a cancellation).
 */
async function lockAndCheck(tx: DB, scope: Scope, id: string, rev: string): Promise<Locked> {
  await lockSwitches(tx);
  const [locked] = await tx.select({ r: aiPendingActions, live: sql<boolean>`${aiPendingActions.expiresAt} > now()` }).from(aiPendingActions).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.userId, scope.userId))).for("update");
  if (!locked) return { stop: { ok: false, error: NOT_VALID } };
  const cur = locked.r;
  if (cur.status === "confirmed") return { stop: await confirmedReplay(tx, scope, cur) };
  if (cur.status !== "pending") return { stop: await statusOutcome(tx, scope, cur) };
  if (!locked.live) return { stop: { ok: false, error: "This confirmation expired (10 minutes). Ask the assistant again." } };
  if (cur.payloadHash !== payloadHash(cur.userId, cur.tool, cur.payload)) return { stop: { ok: false, error: "This confirmation does not match what was shown, so nothing was done." } };
  if (originProblem(cur)) {
    await tx.update(aiPendingActions).set({ status: "cancelled" }).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.status, "pending")));
    await scrubPending(tx, scope.userId, id);
    return { stop: { ok: false, error: RETIRED } };
  }
  // The executor and the target come from the locked row.
  const tool = toolByName(cur.tool);
  if (!tool || tool.kind !== "write" || !tool.execute) return { stop: { ok: false, error: "This action is no longer available." } };
  if (!can(scope.role, tool.perm)) return { stop: { ok: false, error: new AuthzError().message } };
  const rev2 = await authorityNow(tx, scope);
  if (rev2 === null || !can(scope.role, tool.perm) || rev2 !== cur.authRev) {
    await tx.update(aiPendingActions).set({ status: "cancelled" }).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.status, "pending")));
    await scrubPending(tx, scope.userId, id);
    return { stop: { ok: false, error: ACCESS_CHANGED } };
  }
  const payload = cur.payload as Record<string, unknown>;
  const bound = await bindingFor(tx, cur.tool, payload, { lock: true, scope });
  if (bound.unbound) return { stop: { ok: false, error: "This action is no longer available." } };
  if (bound.gone) return { stop: { ok: false, error: `${bound.gone} Nothing was done.` } };
  const off = await switchProblem(tx, scope, bound.branchId);
  if (off) return { stop: { ok: false, error: off } };
  // The person's submission names the revision of the card they are looking at. Anything else is a stale card: it only gets the current card back, and only
  // once the access and the switches above have been confirmed (a person whose access ended is told nothing about the card).
  if ((cur.origin as Origin).rev !== rev) return { stop: { ok: false, error: STALE, refreshed: cardOfRow(cur) } };
  if (bound.problem) return { stop: { ok: false, error: `${bound.problem} Nothing was done.` } };
  return { cur, tool, payload, bound };
}

/** The card shows state that moved: rebuild it from the snapshot, re-arm it, rotate its revision (the old card is now stale), and stop. */
async function refreshCard(tx: DB, cur: Row, bound: Bound): Promise<ConfirmOutcome> {
  const preview = bound.refresh ? bound.refresh(cur.preview as PreviewLines) : (cur.preview as PreviewLines);
  // The refreshed lines were rebuilt from the live rows, so the card now also shows values taken from the records: its badges are recomputed, not reused.
  const old = cur.origin as Origin;
  // Only when a shown value actually moved: a refresh that changes just a warning shows nothing new from the records.
  const moved = JSON.stringify((cur.preview as PreviewLines).lines) !== JSON.stringify(preview.lines);
  const fields: Record<string, FieldSource> = moved ? { ...old.provenance.fields, "live state at refresh": "records" } : old.provenance.fields;
  const origin = resealOrigin({ ...cur, preview }, { ...old, provenance: { ...old.provenance, fields, badges: badgesOf(fields) } }, bound.key);
  const expiresAt = new Date(Date.now() + CONFIRM_TTL_MS);
  await tx.update(aiPendingActions).set({ binding: bound.key, origin, preview, expiresAt }).where(eq(aiPendingActions.id, cur.id));
  const card: PendingCard = { type: "preview", actionId: cur.id, tool: cur.tool, preview, expiresAt: expiresAt.toISOString(), provenance: origin.provenance, rev: origin.rev };
  return { ok: false, error: CHANGED, refreshed: card };
}

async function confirmLocked(db: DB, scope: Scope, id: string, rev: string, now: Date, opts: Opts): Promise<ConfirmOutcome> {
  const hold: { outside?: Outside } = {};
  const claim = randomUUID();
  try {
    const out = await db.transaction(async (rawTx): Promise<ConfirmOutcome> => {
      const tx = rawTx as unknown as DB;
      const l = await lockAndCheck(tx, scope, id, rev);
      if ("stop" in l) return l.stop;
      const { cur, tool, payload, bound } = l;
      // Lock the live objects the preview showed and compare. A change refreshes the card (committed) and does not run.
      if (bound.key !== cur.binding) return refreshCard(tx, cur, bound);
      if (OUTSIDE_TOOLS.includes(cur.tool)) {
        // Claimed here, in the same transaction that checked it; the minutes-long run happens after the lock is released.
        // The claim carries a token of this request: if the commit's acknowledgement is lost, the row shows whose claim it is.
        if (!(await advanceCard(tx, id, { status: "running", result: claimResult(claim) }))) throw new UserError(RETIRED);
        hold.outside = { tool, payload, name: cur.tool, authRev: cur.authRev, branchId: bound.branchId };
        return { ok: true, result: { message: "" } };
      }
      const ctx: ToolCtx = { db: tx, scope, ip: opts.ip ?? "", now, actionId: id, llm: opts.llm };
      const result = await runVia("ai_assistant", () => tool.execute!(ctx, payload));
      // Inside the transaction: a card that can not advance rolls the business write back with it.
      if (!(await advanceCard(tx, id, { status: "confirmed", result }))) throw new UserError(RETIRED);
      await audit(tx, { userId: scope.userId, userName: scope.userName, action: "ai.confirm", entity: "ai_pending_action", entityId: id, details: { tool: cur.tool, via: "ai_assistant" }, ip: opts.ip });
      await scrubPending(tx, scope.userId, id);
      return { ok: true, result };
    });
    if (hold.outside) return runOutside(db, scope, id, hold.outside, now, opts);
    if (!out.ok && !out.refreshed && /expired/.test(out.error)) await cancelRow(db, scope.userId, id);
    return out;
  } catch (e) {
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
    if (now2?.status === "confirmed") {
      // The commit happened, but the receipt goes through the same live permission and branch check as any replay.
      try {
        return await confirmedReplay(db, scope, now2);
      } catch {
        return { ok: true, result: { message: GENERIC_DONE, kick: false }, replayed: true };
      }
    }
    // The claim committed but its acknowledgement was lost: the row is ours (it carries our token), so the run goes ahead instead of being stranded.
    if (hold.outside && now2?.status === "running" && (now2.result as { claim?: string } | null)?.claim === claim) return runOutside(db, scope, id, hold.outside, now, opts);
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

/** The run of a tool that cannot share a transaction. The card was validated and claimed ("running") in a short transaction just before. */
async function runOutside(db: DB, scope: Scope, id: string, run: Outside, now: Date, opts: Opts): Promise<ConfirmOutcome> {
  // The run takes minutes. Before each durable write it calls this: the person's access and the branch's switch are read again (user row locked), and a change since
  // the card was confirmed stops the run with nothing saved.
  const fence = async (tx: DB) => {
    await lockSwitches(tx);
    const rev = await authorityNow(tx, scope);
    if (rev === null || !can(scope.role, run.tool.perm) || rev !== run.authRev) throw new UserError(ACCESS_CHANGED);
    const off = await switchProblem(tx, scope, run.branchId);
    if (off) throw new UserError(off);
  };
  const ctx: ToolCtx = { db, scope, ip: opts.ip ?? "", now, actionId: id, llm: opts.llm, fence };
  let result: ExecResult;
  try {
    result = await runVia("ai_assistant", () => run.tool.execute!(ctx, run.payload));
  } catch (e) {
    const message = e instanceof UserError || e instanceof AuthzError ? e.message : WRITE_FAILED;
    if (!(e instanceof UserError || e instanceof AuthzError)) console.error("assistant action failed:", (e as Error)?.name ?? "unknown");
    await db.update(aiPendingActions).set({ status: "failed", result: { error: message } }).where(eq(aiPendingActions.id, id));
    await scrubPending(db, scope.userId, id);
    return { ok: false, error: message };
  }
  let settled = false;
  try {
    // "unknown" too: a run the reconciler already flagged may still finish.
    settled = await advanceCard(db, id, { status: "confirmed", result }, ["running", "unknown"]);
    if (!settled) throw new Error("card cannot advance");
    await audit(db, { userId: scope.userId, userName: scope.userName, action: "ai.confirm", entity: "ai_pending_action", entityId: id, details: { tool: run.name, via: "ai_assistant" }, ip: opts.ip });
    await scrubPending(db, scope.userId, id);
  } catch {
    /* after the card advanced, a failed audit row or scrub does not change what the person is told: it was saved */
  }
  if (!settled) {
    // The work was saved but the card could not be advanced (no origin, or no longer open): never report plain success. The card is marked unknown, not left running.
    try {
      await db.update(aiPendingActions).set({ status: "unknown", result: { error: UNSETTLED } }).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.status, "running")));
    } catch {
      /* it stays running; the reconciler shows it as unknown later */
    }
    return { ok: false, error: UNSETTLED };
  }
  return { ok: true, result };
}

export async function cancelPending(db: DB, scope: Scope, id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    const done = await tx.update(aiPendingActions).set({ status: "cancelled" }).where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.userId, scope.userId), eq(aiPendingActions.status, "pending"))).returning({ id: aiPendingActions.id });
    if (done.length) await scrubPending(tx, scope.userId, id);
    return done.length > 0;
  });
}

void maskPreview;
