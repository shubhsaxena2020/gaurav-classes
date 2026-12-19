/**
 * Test kit stubs (Wave 0). Packages import from here so tests share one fake context, one tool factory and one
 * scripted planner. WP-02 extends `ScriptedPlanProvider` into the full scripted-plan provider; keep the exports stable.
 */
import { z } from "zod";
import type { DB } from "@/db";
import type { Scope } from "@/server/scope";
import type { Role } from "@/lib/permissions";
import { defineHarnessTool, type AnyHarnessTool, type ToolContext } from "../core/tool";
import type { RunMode } from "../core/ids";
import { emptyLedger, type Budget } from "../core/contract";

export const FIXED_NOW = new Date("2026-12-20T06:30:00.000Z");

export function fakeScope(role: Role = "super_admin", over: Partial<Scope> = {}): Scope {
  return { userId: "00000000-0000-4000-8000-000000000001", userName: "Test User", role, branchIds: [], all: role === "super_admin", ...over };
}

/** A context with a fake DB handle: only for tools that never touch the database. */
export const FAKE_ACTOR_ID = "00000000-0000-4000-8000-000000000001";
export const bigBudget = (): Budget => ({ steps: 100, modelCalls: 100, proCalls: 10, webCalls: 100, wallMs: 300_000 });

/** A context with a fake DB handle: only for tools that never touch the database. */
export function fakeCtx(over: Partial<ToolContext> & { role?: Role; mode?: RunMode } = {}): ToolContext {
  const { role, ...rest } = over;
  const scope = fakeScope(role);
  return {
    db: {} as unknown as DB,
    actor: { actorId: FAKE_ACTOR_ID, purpose: "chat", inputRefs: [] },
    authority: { actorId: FAKE_ACTOR_ID, role: scope.role, active: true, branchIds: scope.branchIds, all: scope.all, loadedAt: FIXED_NOW.getTime() },
    scope,
    ip: "127.0.0.1",
    now: FIXED_NOW,
    mode: "chat",
    ledger: emptyLedger(),
    budget: bigBudget(),
    deadline: { at: FIXED_NOW.getTime() + 300_000, signal: new AbortController().signal },
    ...rest,
  };
}

/** A valid read tool with an echo output, for registry and policy tests. Override anything. */
export function stubTool(over: Partial<AnyHarnessTool> = {}): AnyHarnessTool {
  return defineHarnessTool({
    name: "stub_echo",
    description: "Echo a short word.",
    version: 1,
    perm: "assistant.use",
    input: z.object({ word: z.string().max(40) }),
    output: z.object({ word: z.string().max(40) }),
    capability: "compute",
    data: { reads: [], emits: "D0" },
    taint: { produces: false },
    cost: { estSeconds: 0.01 },
    concurrency: "parallel_safe",
    idempotent: true,
    async run(_ctx, input) {
      return { word: (input as { word: string }).word };
    },
    ...over,
  }) as AnyHarnessTool;
}

/** One scripted model turn: the tool calls the "model" wants to make, or a final answer. */
export type ScriptedTurn = { toolCalls: { name: string; args: unknown }[] } | { answer: string };

/** Deterministic stand-in for the planner model. Returns turns in order; throws when the script runs out. */
export class ScriptedPlanProvider {
  private i = 0;
  readonly seen: unknown[] = [];
  constructor(private readonly turns: readonly ScriptedTurn[]) {}
  next(context?: unknown): ScriptedTurn {
    this.seen.push(context);
    const t = this.turns[this.i++];
    if (!t) throw new Error("ScriptedPlanProvider: script exhausted");
    return t;
  }
  get remaining(): number {
    return this.turns.length - this.i;
  }
}
