/**
 * The HarnessTool contract (plan 2.1). Every package builds tools against this file.
 *
 * Reading guide for tool authors:
 *  - `capability` and `data` are policy inputs: the run engine, not you, decides what is allowed (plan 3.1).
 *  - `output` is mandatory and validated before a result enters the model context.
 *  - Free-text output fields must be length-bounded (`.max(n)`) or labelled with `labelled(schema, "semi" | "untrusted")`;
 *    the registry rejects anything else (plan 3.3 lint).
 *  - Tools that change anything (`write_domain`, `write_money`) MUST define `prepare` (preview first, as today). The
 *    confirmed payload (exactly what the preview showed) is then what `run` receives. Read tools receive the validated `input`.
 *  - Files named `*.tool.ts` under src/server/harness/tools/ are picked up by `scripts/gen-tool-manifest.ts`; each exports
 *    `default` (one tool) or `tools` (an array).
 */
import type { z } from "zod";
import type { DB } from "@/db";
import type { Scope } from "@/server/scope";
import { CAPABILITIES, type Capability, type DataClass, type RunId, type RunMode, type TaintLabel } from "./ids";
import { mergeLineage, type ActorRef, type Authority, type Budget, type Deadline, type EffectLedger, type Lineage } from "./contract";

export type Card = { type: "result"; title: string; text?: string; columns?: string[]; rows?: string[][] };
export type PreviewLines = { title: string; lines: { label: string; value: string }[]; warnings?: string[] };

/** Result of `prepare` (same shape as today's legacy `Prepared`, so the adapter is an identity on it). */
export type Prepared<P = Record<string, unknown>> =
  | { kind: "answer"; model: unknown; card?: Card }
  | { kind: "clarify"; question: string; options: string[] }
  | { kind: "error"; message: string }
  | { kind: "preview"; payload: P; preview: PreviewLines };

export type Progress = { kind: "progress"; message: string; pct?: number };

/** What a tool may touch. Narrow on purpose: no env, no raw fetch, no filesystem. Rebuilt for every call from freshly loaded authority. */
export type ToolContext = {
  db: DB;
  /** Persisted identity of the run (actor + purpose + immutable input refs). Contains no rights. */
  actor: ActorRef;
  /** Rights loaded for THIS call (account active, role, branches, flags). Never cached across effects. */
  authority: Authority;
  /** Legacy server functions take a Scope; it is derived from `authority` per call and must never be persisted. */
  scope: Scope;
  ip: string;
  now: Date;
  mode: RunMode;
  /** Present for harness runs; legacy adapter calls may omit it. */
  runId?: RunId;
  /** The user's own message (used to catch a model completing a half-typed name). */
  userText?: string;
  /** Cumulative effects of the run so far (read-only view). The engine owns it; the offer/admission policy reads it. */
  ledger: EffectLedger;
  /** What is left of the run's budgets. Tools that spend (model/web calls) must stay inside it. */
  budget: Budget;
  /** Cancellation and wall-clock deadline: check `isCancelled(ctx.deadline)` before each external call or batch of rows. */
  deadline: Deadline;
  /** Set when this call belongs to a confirmed pending action: the idempotency key (plan 3.4). */
  actionId?: string;
};

export type ToolCost = { modelCalls?: number; webCalls?: number; estSeconds: number };

export type HarnessTool<I = unknown, O = unknown, P = I> = {
  /** snake_case, stable: it is what the model calls and what traces store. */
  name: string;
  description: string;
  /** Bump when input/output semantics change; recorded in traces. Integer >= 1. */
  version: number;
  /** Existing permission; checked at offer time AND again at execute time. */
  /** Permission key. A key that does not exist in lib/permissions is DENIED everywhere (no fallback); harness.* keys deny until WP-06 adds them. */
  perm: string;
  input: z.ZodType<I>;
  output: z.ZodType<O>;
  capability: Capability;
  data: { reads: readonly DataClass[]; emits: DataClass };
  taint: {
    /** Output can carry text written by other people (labelled per field in `output`). */
    produces: boolean;
    /** Refuse to run (or prepare) once the run is tainted. Writes set this. */
    requiresClean?: boolean;
  };
  cost: ToolCost;
  concurrency: "parallel_safe" | "serial";
  /** Safe to retry on failure (max 2). Non-idempotent tools rely on `ctx.actionId`/effect keys. */
  idempotent: boolean;
  /** Writes: preview first. Required for write_domain and write_money. */
  prepare?(ctx: ToolContext, input: I): Promise<Prepared<P>>;
  /** Read/compute tools: runs on validated `input`. Prepared tools: runs the confirmed `payload`. */
  run(ctx: ToolContext, arg: P): Promise<O> | AsyncIterable<Progress | O>;
  /** UI cards derived from the output by code, no model involved. */
  render?(output: O): Card[];
  /** Set only by the legacy adapter: output schema may be loose (z.unknown) because the old tools predate output schemas. */
  legacy?: boolean;
};

/** Erased form stored in registries and manifests. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyHarnessTool = HarnessTool<any, any, any>;

/** Identity helper that infers the generics from the schemas. */
export function defineHarnessTool<I, O, P = I>(tool: HarnessTool<I, O, P>): HarnessTool<I, O, P> {
  return tool;
}

/** Lineage of a tool result: inherits its inputs' lineage; the tool's own declaration only ever raises it. */
export function lineageOf(t: Pick<AnyHarnessTool, "taint" | "data" | "name">, inputs: readonly Lineage[] = [], sourceId?: string): Lineage {
  const own: Lineage = { label: t.taint.produces ? "untrusted" : "trusted", data: t.data.emits, from: [sourceId ?? `tool:${t.name}`] };
  return mergeLineage(own, ...inputs);
}

/** Write capabilities: anything that changes domain data or money. */
export const WRITE_CAPABILITIES: readonly Capability[] = ["write_domain", "write_money"];
export const isKnownCapability = (c: unknown): c is Capability => CAPABILITIES.includes(c as Capability);
export const isWrite = (t: Pick<AnyHarnessTool, "capability">): boolean => WRITE_CAPABILITIES.includes(t.capability);

/** True when `run` yields a stream (progress then final output). */
export const isStreaming = (r: unknown): r is AsyncIterable<Progress | unknown> => typeof r === "object" && r !== null && Symbol.asyncIterator in r;

/** Mark a free-text output field with who wrote it. Read back by the registry lint and by the taint tracker. */
export function labelled<T extends z.ZodType>(schema: T, label: Exclude<TaintLabel, "trusted">): T {
  return schema.meta({ taint: label }) as T;
}
