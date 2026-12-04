import { and, asc, eq, gte, inArray, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { aiCalls, branches } from "@/db/schema";
import { UserError } from "@/lib/errors";
import { branchCond, type Scope } from "../../scope";
import { AiProviderError, type AiFeature } from "../provider";
import { AI_FAILED_MESSAGE, AI_OFF_MESSAGE, isAiEnabled } from "../service";
import { AI_DISABLED_MESSAGE, AI_OFFLINE_MESSAGE, agentDisabled, AiOfflineError, chatLlmFromEnv, type ChatLlm, type ChatMessage, type ChatResult, type ToolDef } from "./llm";
import { Pseudonymiser } from "../pseudonym";

export type AgentCtx = { db: DB; scope: Scope; ip: string; now?: Date; llm?: ChatLlm; /** a turn-wide counter the loop and eval read */ calls?: { n: number }; /** the branch whose data this call uses: its switch must be on, and the call is booked to it */ branchId?: string; /** names that must not reach the logged prompt (the rows the tools returned) */ names?: Set<string> };

/** Model calls one person may make per hour, per feature family (a generator run uses a dozen). */
export const LIMITS: Record<"assistant" | "test_generator", number> = { assistant: 80, test_generator: 40 };

export class AssistantOffline extends UserError {}

/** The branch an AI call is booked to: the first branch in the caller's reach where the feature is switched on. */
export async function callBranch(db: DB, scope: Scope, feature: AiFeature): Promise<string> {
  const rows = await db.select({ id: branches.id }).from(branches).where(and(branchCond(scope, branches.id), eq(branches.active, true))).orderBy(asc(branches.name));
  for (const b of rows) if (await isAiEnabled(db, b.id, feature)) return b.id;
  throw new UserError(AI_OFF_MESSAGE);
}

/** The per-user hourly cap for one feature family; throws when it is used up. */
export async function assertWithinCap(db: DB, userId: string, feature: "assistant" | "test_generator", now = new Date()) {
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(aiCalls)
    .where(and(eq(aiCalls.userId, userId), eq(aiCalls.feature, feature), gte(aiCalls.createdAt, new Date(now.getTime() - 3600_000))));
  if (n >= LIMITS[feature]) throw new UserError(`You have used the limit of ${LIMITS[feature]} AI requests this hour. Please try again later.`);
}

/** The gate every AI entry point passes first, before any paid or stored side effect: kill switch, the branch's own switch, the hourly cap. */
export async function assertAiAllowed(db: DB, scope: Scope, feature: "assistant" | "test_generator", opts: { branchId?: string; now?: Date } = {}): Promise<string> {
  if (agentDisabled()) throw new UserError(AI_DISABLED_MESSAGE);
  let branchId = opts.branchId;
  if (branchId) {
    if (!(await isAiEnabled(db, branchId, feature))) throw new UserError(AI_OFF_MESSAGE);
  } else branchId = await callBranch(db, scope, feature);
  await assertWithinCap(db, scope.userId, feature, opts.now);
  return branchId;
}

/**
 * One logged model call. Order: kill switch, branch switch, per-user hourly cap, call. Every call that reaches the provider writes an
 * ai_calls row with a scrubbed copy of the prompt (phones and e-mails removed; no keys ever reach it).
 */
export async function callModel(ctx: AgentCtx, feature: "assistant" | "test_generator", messages: ChatMessage[], opts: { tools?: ToolDef[]; timeoutMs?: number; maxTokens?: number; temperature?: number } = {}): Promise<ChatResult> {
  const now = ctx.now ?? new Date();
  const branchId = await assertAiAllowed(ctx.db, ctx.scope, feature, { branchId: ctx.branchId, now });
  const llm = ctx.llm ?? (await chatLlmFromEnv());
  if (!llm) throw new AssistantOffline(AI_OFFLINE_MESSAGE);
  const started = Date.now();
  const scrub = new Pseudonymiser([...(ctx.names ?? [])]);
  const prompt = scrub.scrub(messages.map((m) => `${m.role}: ${"content" in m ? (m.content ?? "") : ""}`).join("\n")).slice(0, 12_000);
  const base = { branchId, userId: ctx.scope.userId, feature, provider: llm.name, model: llm.model, prompt, promptChars: prompt.length };
  if (ctx.calls) ctx.calls.n++;
  try {
    const out = await llm.chat(messages, opts);
    const chars = (out.content ?? "").length + out.toolCalls.reduce((a, t) => a + t.function.arguments.length, 0);
    await ctx.db.insert(aiCalls).values({ ...base, status: "ok", responseChars: chars, latencyMs: Date.now() - started });
    return out;
  } catch (e) {
    const offline = e instanceof AiOfflineError;
    await ctx.db.insert(aiCalls).values({ ...base, status: "error", latencyMs: Date.now() - started, error: e instanceof AiProviderError ? e.message.slice(0, 120) : "unexpected error" });
    throw new AssistantOffline(offline ? AI_OFFLINE_MESSAGE : AI_FAILED_MESSAGE);
  }
}
