import { and, asc, eq, gte, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { aiCalls, branches } from "@/db/schema";
import { UserError } from "@/lib/errors";
import { branchCond, type Scope } from "../../scope";
import { AiProviderError, type AiFeature } from "../provider";
import { AI_FAILED_MESSAGE, AI_OFF_MESSAGE, isAiEnabled } from "../service";
import { AI_DISABLED_MESSAGE, AI_OFFLINE_MESSAGE, agentDisabled, AiOfflineError, chatLlmFromEnv, type ChatLlm, type ChatMessage, type ChatResult, type ToolDef } from "./llm";
import { Boundary, DataBoundaryError, loggedPrompt, outbound } from "../boundary";

export type AgentCtx = { db: DB; scope: Scope; ip: string; now?: Date; llm?: ChatLlm; /** a turn-wide counter the loop and eval read */ calls?: { n: number }; /** the branch whose data this call uses: its switch must be on, and the call is booked to it */ branchId?: string; /** names that must not reach the model or the log (the rows the tools returned) */ names?: Set<string>; /** the run's data boundary (opaque references, local rehydration). Made from `names` when not given. */ boundary?: Boundary };

export class AssistantOffline extends UserError {}

/** The branches in the caller's reach where this feature is switched on, in name order. */
export async function enabledBranchIds(db: DB, scope: Scope, feature: AiFeature): Promise<string[]> {
  const rows = await db.select({ id: branches.id }).from(branches).where(and(branchCond(scope, branches.id), eq(branches.active, true))).orderBy(asc(branches.name));
  const out: string[] = [];
  for (const b of rows) if (await isAiEnabled(db, b.id, feature)) out.push(b.id);
  return out;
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

/** Per-user ceilings on model calls: per hour (the cost cap) and per minute (a burst brake). Both are counted in ai_calls, so they hold across server instances. */
export const LIMITS: Record<"assistant" | "test_generator", number> = { assistant: 80, test_generator: 40 };
export const PER_MINUTE: Record<"assistant" | "test_generator", number> = { assistant: 40, test_generator: 40 };

async function countCalls(db: DB, userId: string, feature: "assistant" | "test_generator", since: Date): Promise<number> {
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(aiCalls)
    .where(and(eq(aiCalls.userId, userId), eq(aiCalls.feature, feature), gte(aiCalls.createdAt, since)));
  return n;
}

/** Throws when the hourly or per-minute ceiling is used up. Counts every ai_calls row, including reserved ones that have not finished. */
export async function assertWithinCap(db: DB, userId: string, feature: "assistant" | "test_generator", now = new Date()) {
  if ((await countCalls(db, userId, feature, new Date(now.getTime() - 3600_000))) >= LIMITS[feature]) throw new UserError(`You have used the limit of ${LIMITS[feature]} AI requests this hour. Please try again later.`);
  if ((await countCalls(db, userId, feature, new Date(now.getTime() - 60_000))) >= PER_MINUTE[feature]) throw new UserError("You are sending AI requests too fast. Please wait a minute and try again.");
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
  await assertWithinCap(db, scope.userId, feature, opts.now);
  return branchId;
}

/**
 * Checks the caps and books the call in one step. A per-user advisory lock serialises the check and the insert, so parallel requests
 * cannot all pass the check before any of them has a row; the row exists (status "pending") before the provider is called.
 */
async function reserveCall(db: DB, userId: string, feature: "assistant" | "test_generator", row: typeof aiCalls.$inferInsert, now: Date): Promise<string> {
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`gc-ai-cap:${userId}:${feature}`}))`);
    await assertWithinCap(tx, userId, feature, now);
    const [r] = await tx.insert(aiCalls).values({ ...row, status: "pending" }).returning({ id: aiCalls.id });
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
export async function callModel(ctx: AgentCtx, feature: "assistant" | "test_generator", messages: ChatMessage[], opts: { tools?: ToolDef[]; timeoutMs?: number; maxTokens?: number; temperature?: number } = {}): Promise<ChatResult> {
  const now = ctx.now ?? new Date();
  const branchId = await assertAiSwitches(ctx.db, ctx.scope, feature, { branchId: ctx.branchId });
  const llm = ctx.llm ?? (await chatLlmFromEnv());
  if (!llm) throw new AssistantOffline("The AI assistant is offline. Ask the administrator to check the model and gateway settings.");
  const started = Date.now();
  // The data boundary is applied to the messages that are actually sent. What is logged is that same minimised copy (or only its size).
  const boundary = ctx.boundary ?? new Boundary({ names: ctx.names });
  let sent;
  try {
    sent = outbound(boundary, messages);
  } catch (e) {
    if (e instanceof DataBoundaryError) throw new AssistantOffline(AI_FAILED_MESSAGE);
    throw e;
  }
  const full = sent.map((m) => `${m.role}: ${"content" in m ? (m.content ?? "") : ""}`).join("\n");
  const base = { branchId, userId: ctx.scope.userId, feature, provider: llm.name, model: llm.model, prompt: loggedPrompt(full), promptChars: Math.min(full.length, 12_000) };
  // Reserve first (caps checked under a per-user lock), then call: the booking exists before any money is spent.
  const callId = await reserveCall(ctx.db, ctx.scope.userId, feature, { ...base, status: "pending" }, now);
  if (ctx.calls) ctx.calls.n++;
  try {
    const out = boundary.inResult(await llm.chat(sent, { ...opts, feature }));
    const chars = (out.content ?? "").length + out.toolCalls.reduce((a, t) => a + t.function.arguments.length, 0);
    await ctx.db.update(aiCalls).set({ status: "ok", responseChars: chars, latencyMs: Date.now() - started }).where(eq(aiCalls.id, callId));
    return out;
  } catch (e) {
    const offline = e instanceof AiOfflineError;
    await ctx.db.update(aiCalls).set({ status: "error", latencyMs: Date.now() - started, error: e instanceof AiProviderError ? e.message.slice(0, 120) : "unexpected error" }).where(eq(aiCalls.id, callId));
    if (offline) throw new AssistantOffline(e.message.startsWith("The AI gateway") ? "AI assistant is offline. " + e.message + " Please try again later." : AI_OFFLINE_MESSAGE);
    if (e instanceof AiProviderError && /^HTTP \d{3}$/.test(e.message)) throw new AssistantOffline(`The AI service could not answer (${e.message}). Please try again later.`);
    if (e instanceof AiProviderError && e.message === "timeout") throw new AssistantOffline("The AI service took too long to reply. Please try again.");
    throw new AssistantOffline(AI_FAILED_MESSAGE);
  }
}
