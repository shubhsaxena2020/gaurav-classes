/**
 * WP-11 step executor for SCHEDULED runs only. It runs a registered read-only tool by name and nothing else:
 *  - a run whose mode is not "scheduled" is refused (this executor is never the chat executor),
 *  - the tool is re-checked against the W0 policy on the authority loaded for THIS step (permission, capability, no prepare/confirm),
 *  - input and output are validated with the tool's own schemas, and the engine's `checkpoint` re-checks fence, gate and authority first,
 *  - the paid budget handed to a tool is zero: scheduled digests are model-free, so a tool that tried to spend would be refused by its own limit.
 * A step that would need a Confirm card cannot be expressed: `needs_confirm` is never returned.
 */
import { sql } from "drizzle-orm";
import { emptyLedger, recordEffect, type EffectLedger, type Lineage, type Outcome } from "../core/contract";
import { lineageOf, isStreaming, type AnyHarnessTool, type Progress, type ToolContext } from "../core/tool";
import type { ToolRegistry } from "../core/registry";
import { fromJson, rows } from "../runtime/db";
import type { StepCtx, StepExecutor } from "../runtime/engine";
import { scheduledStepBlock } from "./policy";
import type { RunMode } from "../core/ids";

/** What the earlier steps of this run already did, rebuilt from their stored outcomes (the engine keeps no in-memory state between units). */
async function ledgerBefore(ctx: StepCtx, registry: ToolRegistry): Promise<{ ledger: EffectLedger; lineages: Lineage[] }> {
  let ledger = emptyLedger();
  const lineages: Lineage[] = [];
  const prev = await rows<{ idx: number; outcome: unknown }>(ctx.db, sql`select idx, outcome from harness_steps where run_id = ${ctx.runId} and idx < ${ctx.stepIdx} and state = 'done' order by idx`);
  const plan = await rows<{ plan: unknown }>(ctx.db, sql`select plan from harness_runs where id = ${ctx.runId}`);
  const steps = plan[0] ? fromJson<{ name: string }[]>(plan[0].plan) : [];
  for (const p of prev) {
    const o = p.outcome ? fromJson<{ lineage?: Lineage }>(p.outcome) : null;
    const t = steps[p.idx] ? registry.get(steps[p.idx].name) : undefined;
    if (!o?.lineage || !t) continue;
    lineages.push(o.lineage);
    ledger = recordEffect(ledger, t.capability, o.lineage);
  }
  return { ledger, lineages };
}

const lastOutput = async (r: ReturnType<AnyHarnessTool["run"]>): Promise<unknown> => {
  if (!isStreaming(r)) return r;
  let out: unknown;
  for await (const item of r as AsyncIterable<Progress | unknown>) if (!(typeof item === "object" && item !== null && (item as Progress).kind === "progress")) out = item;
  return out;
};

export function scheduledToolExecutor(registry: ToolRegistry): StepExecutor {
  return async (ctx: StepCtx): Promise<Outcome<unknown>> => {
    if (ctx.mode !== "scheduled") return { status: "denied", reason: "mode" };
    const block = scheduledStepBlock(registry, ctx.step.name, ctx.authority);
    if (block || !registry.get(ctx.step.name)) return { status: "denied", reason: block?.reason ?? "unknown_tool" };
    const tool = registry.get(ctx.step.name)!;
    const input = tool.input.safeParse(ctx.step.args ?? {});
    if (!input.success) return { status: "error", code: "invalid_input", message: "The scheduled step has invalid input.", retryable: false };
    // Fence, emergency gate and authority are re-read before the tool touches anything.
    await ctx.checkpoint(tool.perm);
    const { ledger, lineages } = await ledgerBefore(ctx, registry);
    const toolCtx: ToolContext = {
      db: ctx.db,
      actor: { actorId: ctx.actor.actorId, purpose: ctx.actor.purpose, inputRefs: ctx.actor.inputRefs },
      authority: ctx.authority,
      scope: ctx.scope,
      ip: "scheduler",
      now: new Date(),
      mode: "scheduled" as RunMode,
      runId: ctx.runId as ToolContext["runId"],
      ledger,
      budget: { steps: 0, modelCalls: 0, proCalls: 0, webCalls: 0, wallMs: Math.max(0, ctx.deadline.at - Date.now()) },
      deadline: ctx.deadline,
    };
    const raw = await lastOutput(tool.run(toolCtx, input.data));
    const output = tool.output.safeParse(raw);
    if (!output.success) return { status: "error", code: "invalid_output", message: "The tool returned something unexpected.", retryable: false };
    return { status: "ok", output: output.data, lineage: lineageOf(tool, lineages) };
  };
}
