import { and, asc, eq, gte, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { aiCalls, aiSwitches, branches } from "@/db/schema";
import { audit } from "@/lib/audit";
import { UserError } from "@/lib/errors";
import { isUuid } from "../access";
import { AI_SWITCH_LOCK } from "./switch-lock";
import { assertBranch, branchCond, type Scope } from "../scope";
import { Boundary, DataBoundaryError, loggedPrompt, outboundText, rosterNames } from "./boundary";
import { AiProviderError, providerFromEnv, type AiFeature, type AiProvider } from "./provider";

export const AI_FEATURES: { key: AiFeature; label: string; help: string }[] = [
  { key: "fee_reminder", label: "Fee-reminder drafts", help: "Polite English wording for the dues list. A person sends each one by WhatsApp." },
  { key: "mcq_generator", label: "MCQ draft generator", help: "Drafts questions from chapter notes. A teacher approves each one; nothing goes live by itself." },
  { key: "assistant", label: "AI assistant (chat)", help: "A chat panel (Ctrl+J) that looks things up and prepares changes for staff. Every change is shown as a preview and only saved after a person confirms." },
  { key: "test_generator", label: "AI test-paper generator", help: "Builds a hidden draft test from the uploaded past papers. Doubtful questions are flagged; a person reviews and publishes." },
];
const isFeature = (f: string): f is AiFeature => AI_FEATURES.some((x) => x.key === f);

/** Shown whenever a screen cannot use AI. One wording, so staff learn it. */
export const AI_OFF_MESSAGE = "AI helpers are switched off. The owner or a centre admin can turn them on under AI settings.";
export const AI_FAILED_MESSAGE = "The AI service did not answer, so nothing was drafted. Nothing has been changed. Please try again in a few minutes.";
export const AI_LIMIT = 40;

export type SwitchRow = { branchId: string; branchName: string; features: Record<AiFeature, boolean> };

export async function listSwitches(db: DB, scope: Scope): Promise<SwitchRow[]> {
  const bs = await db.select({ id: branches.id, name: branches.name }).from(branches).where(and(branchCond(scope, branches.id), eq(branches.active, true))).orderBy(asc(branches.name));
  const rows = bs.length ? await db.select().from(aiSwitches) : [];
  return bs.map((b) => ({
    branchId: b.id,
    branchName: b.name,
    features: Object.fromEntries(AI_FEATURES.map((f) => [f.key, rows.some((r) => r.branchId === b.id && r.feature === f.key && r.enabled)])) as Record<AiFeature, boolean>,
  }));
}

export async function isAiEnabled(db: DB, branchId: string, feature: AiFeature): Promise<boolean> {
  // The switch counts only on a branch that is still active (an archived branch's leftover switch is not a permission).
  const [r] = await db.select({ enabled: aiSwitches.enabled }).from(aiSwitches).innerJoin(branches, eq(branches.id, aiSwitches.branchId)).where(and(eq(aiSwitches.branchId, branchId), eq(aiSwitches.feature, feature), eq(branches.active, true)));
  return !!r?.enabled;
}

export async function setSwitch(db: DB, scope: Scope, branchId: string, feature: string, enabled: boolean, ip = "") {
  if (!isUuid(branchId)) throw new UserError("Pick a branch.");
  assertBranch(scope, branchId);
  if (!isFeature(feature)) throw new UserError("Unknown AI feature.");
  await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${AI_SWITCH_LOCK}))`);
    await tx
      .insert(aiSwitches)
      .values({ branchId, feature, enabled, updatedBy: scope.userId })
      .onConflictDoUpdate({ target: [aiSwitches.branchId, aiSwitches.feature], set: { enabled, updatedBy: scope.userId, updatedAt: new Date() } });
    await audit(tx, { userId: scope.userId, userName: scope.userName, branchId, action: "ai.switch", entity: "ai_switch", entityId: feature, details: { feature, enabled }, ip });
  });
}

export type AiRun = { text: string; callId: string; provider: string };

/**
 * The only way the app talks to a model. Order matters: the branch switch is checked first (off = nothing leaves the
 * server), then the per-user hourly cap, then the call. Every attempt that reaches a provider is logged in ai_calls with
 * the pseudonymised prompt; a provider failure is logged and turned into one clear message.
 */
export async function runAi(
  db: DB,
  scope: Scope,
  opts: { branchId: string; feature: AiFeature; system: string; prompt: string; payload?: Record<string, unknown>; provider?: AiProvider; now?: Date },
): Promise<AiRun> {
  assertBranch(scope, opts.branchId);
  if (!(await isAiEnabled(db, opts.branchId, opts.feature))) throw new UserError(AI_OFF_MESSAGE);
  const now = opts.now ?? new Date();
  const provider = opts.provider ?? providerFromEnv();
  const started = Date.now();
  // The data boundary: roster names, phone numbers and e-mail addresses never leave as themselves. Generated text comes back with neutral words, not names.
  const boundary = new Boundary({ names: await rosterNames(db, scope), inbound: "neutral" });
  let sent;
  try {
    sent = outboundText(boundary, { system: opts.system, prompt: opts.prompt, payload: opts.payload });
  } catch (e) {
    if (e instanceof DataBoundaryError) throw new UserError(AI_FAILED_MESSAGE);
    throw e;
  }
  const base = { branchId: opts.branchId, userId: scope.userId, feature: opts.feature, provider: provider.name, model: provider.model, prompt: loggedPrompt(`${sent.system}\n\n${sent.prompt}`), promptChars: sent.system.length + sent.prompt.length };
  // Reserve before the provider call: the cap check and the row insert happen under a per-user lock, so parallel requests cannot all pass.
  const callId = await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`gc-ai-cap:${scope.userId}:legacy`}))`);
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(aiCalls).where(and(eq(aiCalls.userId, scope.userId), gte(aiCalls.createdAt, new Date(now.getTime() - 3600_000))));
    if (n >= AI_LIMIT) throw new UserError(`You have used the limit of ${AI_LIMIT} AI requests this hour. Please try again later.`);
    const [r] = await tx.insert(aiCalls).values({ ...base, status: "pending" }).returning({ id: aiCalls.id });
    return r.id;
  });
  try {
    const text = boundary.in(await provider.complete({ feature: opts.feature, system: sent.system, prompt: sent.prompt, payload: sent.payload }));
    await db.update(aiCalls).set({ status: "ok", responseChars: text.length, latencyMs: Date.now() - started }).where(eq(aiCalls.id, callId));
    return { text, callId, provider: provider.name };
  } catch (e) {
    await db.update(aiCalls).set({ status: "error", latencyMs: Date.now() - started, error: e instanceof AiProviderError ? e.message.slice(0, 120) : "unexpected error" }).where(eq(aiCalls.id, callId));
    throw new UserError(AI_FAILED_MESSAGE);
  }
}

export async function markCallUnusable(db: DB, callId: string, reason: string) {
  await db.update(aiCalls).set({ status: "unusable", error: reason.slice(0, 120) }).where(eq(aiCalls.id, callId));
}

export async function recentCalls(db: DB, scope: Scope, limit = 15) {
  return db
    .select({ id: aiCalls.id, feature: aiCalls.feature, provider: aiCalls.provider, status: aiCalls.status, promptChars: aiCalls.promptChars, responseChars: aiCalls.responseChars, latencyMs: aiCalls.latencyMs, error: aiCalls.error, createdAt: aiCalls.createdAt, branchName: branches.name })
    .from(aiCalls)
    .innerJoin(branches, eq(branches.id, aiCalls.branchId))
    .where(branchCond(scope, aiCalls.branchId))
    .orderBy(sql`${aiCalls.createdAt} desc`)
    .limit(limit);
}
