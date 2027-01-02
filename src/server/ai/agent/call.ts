import { checkTurn, trackTurn } from "./turn-state";
import { and, asc, eq, gt, gte, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { todayIST } from "@/lib/money";
import { aiCalls, aiSwitches, branches } from "@/db/schema";
import { UserError } from "@/lib/errors";
import { branchCond, type Scope } from "../../scope";
import { AiProviderError, type AiFeature } from "../provider";
import { AI_OFF_MESSAGE, isAiEnabled } from "../service";
import { AI_DISABLED_MESSAGE, AI_OFFLINE_MESSAGE, agentDisabled, AiOfflineError, chatLlmFromEnv, type ChatLlm, type ChatMessage, type ChatResult, type ToolDef } from "./llm";
import { Boundary, DataBoundaryError, loggedPrompt, outbound } from "../boundary";

export type AgentCtx = { message?: { reserved: boolean; warning?: string }; signal?: AbortSignal; db: DB; scope: Scope; ip: string; now?: Date; llm?: ChatLlm; /** a turn-wide counter the loop and eval read */ calls?: { n: number }; /** the branch whose data this call uses: its switch must be on, and the call is booked to it */ branchId?: string; /** names that must not reach the model or the log (the rows the tools returned) */ names?: Set<string>; /** the run's data boundary (opaque references, local rehydration). Made from `names` when not given. */ boundary?: Boundary };

export class AssistantOffline extends UserError {
  /** true when the fault is in this app, so it is never reported as the AI service failing */
  constructor(message: string, readonly ours = false) { super(message); }
}

export const OWN_FAULT_MESSAGE = "This step failed because of a fault in this app, not in the AI service. Nothing was changed by it.";

/** Why a model call failed, for the server log. No prompt or reply text goes in. */
function logFailure(feature: string, cause: string, ms: number) {
  console.error("[ai-fail] feature=" + feature + " ms=" + ms + " cause=" + cause);
}

/** The branches in the caller's reach where this feature is switched on, in name order. */
export async function enabledBranches(db: DB, scope: Scope, feature: AiFeature) {
  return db.select({ id: branches.id, name: branches.name }).from(branches)
    .innerJoin(aiSwitches, eq(branches.id, aiSwitches.branchId))
    .where(and(branchCond(scope, branches.id), eq(branches.active, true), eq(aiSwitches.feature, feature), eq(aiSwitches.enabled, true)))
    .orderBy(asc(branches.name));
}

export async function enabledBranchIds(db: DB, scope: Scope, feature: AiFeature) {
  return (await enabledBranches(db, scope, feature)).map(b => b.id);
}

/** The branch an AI call is booked to: the first branch in the caller's reach where the feature is switched on. */
export async function callBranch(db: DB, scope: Scope, feature: AiFeature): Promise<string> {
  const [first] = await enabledBranchIds(db, scope, feature);
  if (!first) throw new UserError(AI_OFF_MESSAGE);
  return first;
}

/**
 * The caller's scope cut down to the branches where the feature is switched on. Everything the assistant reads or resolves goes through
 * this scope, so a branch whose switch is off is never read, never sent to the provider and never written, even for the owner or an
 * admin of several branches. Nothing switched on gives an empty scope (every query then matches nothing).
 */
export async function aiScope(db: DB, scope: Scope, feature: AiFeature): Promise<Scope> {
  return { ...scope, branchIds: await enabledBranchIds(db, scope, feature), all: false };
}

/** The first call reserves one message. Further calls remain in the cost log as assistant_step. */
export const LIMITS = { assistant: 60, test_generator: 40 };

export async function assertWithinCap(db: DB, userId: string, feature: keyof typeof LIMITS, now = new Date(), branchId?: string, chat = false) {
  const hour = new Date(now.getTime() - 3600_000);
  const rows = await db.select({ at: aiCalls.createdAt }).from(aiCalls)
    .where(and(eq(aiCalls.userId, userId), eq(aiCalls.feature, feature), gt(aiCalls.createdAt, hour)))
    .orderBy(sql`${aiCalls.createdAt} desc`).limit(LIMITS[feature]);
  if (rows.length >= LIMITS[feature]) {
    const opens = new Date(rows[rows.length - 1].at.getTime() + 3600_000);
    const time = opens.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" });
    throw new UserError(`You have reached the hourly limit of ${LIMITS[feature]} ${feature === "assistant" ? "messages" : "requests"}. Try again at ${time} IST.`);
  }
  // Public admissions and standalone guided forms retain their burst brake.
  if (!chat && rows[39] && rows[39].at.getTime() > now.getTime() - 60_000) {
    throw new UserError("You are sending requests too fast. Try again in one minute.");
  }
  if (feature !== "assistant" || !branchId) return;
  const configured = Number(process.env.AI_BRANCH_DAILY_LIMIT);
  const limit = Number.isSafeInteger(configured) && configured > 0 ? configured : 5000;
  const midnight = new Date(todayIST(now) + "T00:00:00+05:30");
  const daily = Number(process.env.AI_USER_DAILY_LIMIT);
  const personal = Number.isSafeInteger(daily) && daily > 0 ? daily : 300;
  const [{ n, mine }] = await db.select({
    n: sql<number>`count(*) filter (where ${aiCalls.branchId} = ${branchId})::int`,
    mine: sql<number>`count(*) filter (where ${aiCalls.userId} = ${userId})::int`,
  }).from(aiCalls).where(and(eq(aiCalls.feature, feature), gte(aiCalls.createdAt, midnight),
    sql`${aiCalls.createdAt} < ${new Date(+midnight + 86400000).toISOString()}::timestamptz`));
  if (mine >= personal) throw new UserError("You have reached your daily message limit. Try again at midnight IST.");
  if (n >= limit) throw new UserError("Your branch has reached its daily message limit. Try again at midnight IST.");
  const remaining = (who: string, left: number, max: number) => left <= 0 || left > Math.max(1, Math.floor(max / 10)) ? "" :
    who + " " + left + " message" + (left === 1 ? "" : "s") + " left until midnight IST.";
  return [remaining("You have", personal - mine - 1, personal), remaining("The centre has", limit - n - 1, limit)].filter(Boolean).join(" ");
}

/** Kill switch and the branch's own switch only (no cost cap). What a stored preview needs at prepare time and at Confirm. */
export async function assertAiSwitches(db: DB, scope: Scope, feature: "assistant" | "test_generator", opts: { branchId?: string } = {}): Promise<string> {
  if (agentDisabled()) throw new UserError(AI_DISABLED_MESSAGE);
  if (opts.branchId) {
    if (!(await isAiEnabled(db, opts.branchId, feature))) throw new UserError(AI_OFF_MESSAGE);
    return opts.branchId;
  }
  return callBranch(db, scope, feature);
}

/** The gate every AI entry point passes first, before any paid or stored side effect: kill switch, the branch's own switch, the caps. */
export async function assertAiAllowed(db: DB, scope: Scope, feature: "assistant" | "test_generator", opts: { branchId?: string; now?: Date } = {}): Promise<string> {
  const branchId = await assertAiSwitches(db, scope, feature, opts);
  await assertWithinCap(db, scope.userId, feature, opts.now, branchId);
  return branchId;
}

/**
 * Checks the caps and books the call in one step. A per-user advisory lock serialises the check and the insert, so parallel requests
 * cannot all pass the check before any of them has a row; the row exists (status "pending") before the provider is called.
 */
async function reserveCall(db: DB, userId: string, feature: "assistant" | "test_generator", row: typeof aiCalls.$inferInsert, now: Date, message?: AgentCtx["message"]): Promise<string> {
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`gc-ai-cap:${userId}:${feature}`}))`);
    if (feature === "assistant") await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"gc-ai-day:" + row.branchId}))`);
    const warning = await assertWithinCap(tx, userId, feature, now, row.branchId, !!message);
    if (message) message.warning = warning;
    const [r] = await tx.insert(aiCalls).values({ ...row, status: "pending" }).returning({ id: aiCalls.id });
    if (message) await trackTurn(tx, "calls", r.id);
    return r.id;
  });
}

/** Fails with the offline message when no chat model is configured (or its endpoint is not on the allowlist), without booking or spending anything. */
export async function assertModelConfigured(ctx: Pick<AgentCtx, "llm">): Promise<void> {
  if (ctx.llm) return;
  if (!(await chatLlmFromEnv())) throw new AssistantOffline(AI_OFFLINE_MESSAGE);
}

/**
 * One logged model call. Order: kill switch, branch switch, reserve (per-user caps, then the ai_calls row), call. Every call that reaches the provider has an
 * ai_calls row with a scrubbed copy of the prompt (phones and e-mails removed; no keys ever reach it).
 */
export async function callModel(ctx: AgentCtx, feature: "assistant" | "test_generator", messages: ChatMessage[], opts: { onText?: (text: string) => void; tools?: ToolDef[]; timeoutMs?: number; maxTokens?: number; temperature?: number } = {}): Promise<ChatResult> {
  const now = ctx.now ?? new Date();
  const branchId = await assertAiSwitches(ctx.db, ctx.scope, feature, { branchId: ctx.branchId });
  await checkTurn(ctx.db);
  const llm = ctx.llm ?? (await chatLlmFromEnv());
  if (!llm) throw new AssistantOffline(AI_OFFLINE_MESSAGE);
  const started = Date.now();
  // The data boundary is applied to the messages that are actually sent. What is logged is that same minimised copy (or only its size).
  const boundary = ctx.boundary ?? new Boundary({ names: ctx.names });
  let sent;
  try {
    sent = outbound(boundary, messages);
  } catch (e) {
    if (e instanceof DataBoundaryError) {
      logFailure(feature, "refused by us before sending: " + e.message, Date.now() - started);
      throw new AssistantOffline(OWN_FAULT_MESSAGE, true);
    }
    throw e;
  }
  const full = sent.map((m) => `${m.role}: ${"content" in m ? (m.content ?? "") : ""}`).join("\n");
  const base = { branchId, userId: ctx.scope.userId, feature, provider: llm.name, model: llm.model, prompt: loggedPrompt(full), promptChars: Math.min(full.length, 12_000) };
  // Reserve first (caps checked under a per-user lock), then call: the booking exists before any money is spent.
  const row = { ...base, status: "pending", createdAt: now };
  const message = feature === "assistant" ? ctx.message : undefined;
  const callId = message?.reserved
    ? (await ctx.db.insert(aiCalls).values({ ...row, feature: "assistant_step" }).returning({ id: aiCalls.id }))[0].id
    : await reserveCall(ctx.db, ctx.scope.userId, feature, row, now, message);
  if (message) message.reserved = true;
  if (ctx.calls) ctx.calls.n++;
  try {
    const onText = opts.onText && ((partial: string) => {
      const bracket = partial.lastIndexOf("[");
      const safe = bracket > partial.lastIndexOf("]") ? partial.slice(0, bracket) : partial;
      opts.onText?.(boundary.in(safe));
    });
    const out = boundary.inResult(await llm.chat(sent, { ...opts, onText, signal: ctx.signal, feature, branchId }));
    const chars = (out.content ?? "").length + out.toolCalls.reduce((a, t) => a + t.function.arguments.length, 0);
    await ctx.db.update(aiCalls).set({ status: "ok", ...(out.model ? { model: out.model } : {}), responseChars: chars, latencyMs: Date.now() - started }).where(eq(aiCalls.id, callId));
    return out;
  } catch (e) {
    const offline = e instanceof AiOfflineError;
    const cause = ctx.signal?.aborted ? "stopped by us (turn ended or Stop)"
      : e instanceof AiProviderError ? offline ? "no usable answer from the service" : e.message.slice(0, 120)
        : "our error " + (e instanceof Error ? e.name + ": " + e.message.slice(0, 160) : "unknown");
    logFailure(feature, cause, Date.now() - started);
    await ctx.db.update(aiCalls).set({ status: "error", latencyMs: Date.now() - started, error: e instanceof AiProviderError ? e.message.slice(0, 120) : cause.slice(0, 120) }).where(eq(aiCalls.id, callId));
    ctx.signal?.throwIfAborted();
    if (e instanceof AiProviderError && /timeout|timed out/i.test(e.message))
      throw new AssistantOffline("The answer took too long. Please retry to continue.");
    if (offline || e instanceof AiProviderError) throw new AssistantOffline(AI_OFFLINE_MESSAGE);
    throw new AssistantOffline(OWN_FAULT_MESSAGE, true);
  }
}
