/**
 * WP-02 run state machine: pure vocabulary, limits and transition rules. No DB, no clock, no I/O.
 *
 * Execution model (plan A.1/A.5, Codex H-06/H-08/H-15): a run is advanced by SHORT, bounded invocations ("units"), each of which
 * claims a lease with a fencing generation, runs a few steps and yields. Nothing runs unattended: a yielded run is `paused` until
 * a signed-in user's browser (poll hint) or the Resume button asks for the next unit. No timers, no crons, no SSE.
 */
import { z } from "zod";
import { ActorRefSchema, BudgetSchema } from "../core/contract";
import { RUN_MODES } from "../core/ids";

export const RUN_STATUSES = ["queued", "running", "paused", "awaiting_input", "completed", "failed", "cancelled", "killed", "budget_exceeded", "deadline", "hop_cap", "denied"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const TERMINAL_STATUSES = ["completed", "failed", "cancelled", "killed", "budget_exceeded", "deadline", "hop_cap", "denied"] as const satisfies readonly RunStatus[];
export const isTerminalStatus = (s: string): boolean => (TERMINAL_STATUSES as readonly string[]).includes(s);
export const CLAIMABLE_STATUSES = ["queued", "running"] as const satisfies readonly RunStatus[];
export const RESUMABLE_STATUSES = ["paused", "awaiting_input"] as const satisfies readonly RunStatus[];

const ALLOWED: Record<RunStatus, readonly RunStatus[]> = {
  queued: ["running", "cancelled", "killed", "denied", "deadline", "hop_cap"],
  running: ["paused", "awaiting_input", "completed", "failed", "cancelled", "killed", "budget_exceeded", "deadline", "hop_cap", "denied", "running"],
  paused: ["queued", "cancelled", "killed", "denied", "deadline"],
  awaiting_input: ["queued", "cancelled", "killed", "denied", "deadline"],
  completed: [],
  failed: [],
  cancelled: [],
  killed: [],
  budget_exceeded: [],
  deadline: [],
  hop_cap: [],
  denied: [],
};
export const canTransition = (from: RunStatus, to: RunStatus): boolean => ALLOWED[from].includes(to);

export const LIMITS = {
  maxHops: 12,
  leaseMs: 270_000,
  unitMs: 240_000,
  finalizeMs: 15_000,
  maxStepsPerUnit: 3,
  maxStepAttempts: 3,
  maxActivePerActor: 3,
  maxActiveGlobal: 8,
  maxWallMs: 60 * 60_000,
  maxPlanSteps: 20,
  maxOutcomeBytes: 32_768,
  dailyCaps: { model: 5000, pro: 300, web: 600 } as Record<"model" | "pro" | "web", number>,
  maxEffectAttempts: 3,
};
export type Limits = typeof LIMITS;

export const POLL_BASE_MS = 3000;
export const POLL_MAX_MS = 15_000;
export const POLL_MIN_GAP_MS = 2500;
export const MAX_POLLED_RUNS = 8;
/** An approval (Confirm card) is valid this long, measured on the DB clock when the step asks. */
export const APPROVAL_TTL_MS = 10 * 60_000;
export const pollDelayMs = (idleStreak: number): number => Math.min(POLL_MAX_MS, Math.round(POLL_BASE_MS * 1.5 ** Math.max(0, Math.min(6, Math.floor(idleStreak)))));

export const PlanStepSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]{0,15}$/),
  name: z.string().min(1).max(48),
  title: z.string().min(1).max(200).default("Step"),
  args: z.unknown().optional(),
  estSeconds: z.number().min(0).max(240).default(1),
});
export type PlanStep = z.infer<typeof PlanStepSchema>;

export const StartRunSchema = z.object({
  actor: z.object({ purpose: ActorRefSchema.shape.purpose, inputRefs: ActorRefSchema.shape.inputRefs.default([]) }),
  mode: z.enum(RUN_MODES).default("chat"),
  plan: z.array(PlanStepSchema).min(1).max(LIMITS.maxPlanSteps).refine((p) => new Set(p.map((s) => s.id)).size === p.length, "step ids must be unique"),
  budget: BudgetSchema.partial().optional(),
});
export type StartRunInput = z.input<typeof StartRunSchema>;

export const istDay = (d: Date): string => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
