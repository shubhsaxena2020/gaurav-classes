/**
 * Branded identifiers and the closed vocabularies shared by every harness package.
 * Pure module: no DB, no env, safe to import anywhere (client code excluded by convention).
 */
import { randomUUID } from "node:crypto";

declare const brand: unique symbol;
export type Brand<T, B extends string> = T & { readonly [brand]: B };

export type RunId = Brand<string, "run">;
export type StepId = Brand<string, "step">;
export type ArtifactId = Brand<string, "artifact">;
export type SourceId = Brand<string, "source">;
export type PlanStepId = Brand<string, "plan_step">;

const PREFIX = { run: "run", step: "stp", artifact: "art", source: "src", plan_step: "pln" } as const;
type Kind = keyof typeof PREFIX;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

const make = <T extends string>(kind: Kind) => (): Brand<string, T> => `${PREFIX[kind]}_${randomUUID()}` as Brand<string, T>;
export const newRunId = make<"run">("run");
export const newStepId = make<"step">("step");
export const newArtifactId = make<"artifact">("artifact");
export const newSourceId = make<"source">("source");

const isKind = (kind: Kind, v: unknown): v is string => typeof v === "string" && new RegExp(`^${PREFIX[kind]}_${UUID}$`).test(v);
export const isRunId = (v: unknown): v is RunId => isKind("run", v);
export const isStepId = (v: unknown): v is StepId => isKind("step", v);
export const isArtifactId = (v: unknown): v is ArtifactId => isKind("artifact", v);
export const isSourceId = (v: unknown): v is SourceId => isKind("source", v);

/** Plan step ids are short model-written labels (`s1`, `s2`), validated by the plan schema, not UUIDs. */
export const PLAN_STEP_ID = /^[a-z][a-z0-9_]{0,15}$/;
export const asPlanStepId = (v: string): PlanStepId => {
  if (!PLAN_STEP_ID.test(v)) throw new Error(`invalid plan step id: ${v}`);
  return v as PlanStepId;
};

/** Opaque handle to quarantined text the planner may pass to renderers but never read (plan 3.2), e.g. `$ref:src_17.q3`. */
export const REF_HANDLE = /^\$ref:[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*$/;
export type RefHandle = Brand<string, "ref">;
export const isRefHandle = (v: unknown): v is RefHandle => typeof v === "string" && v.length <= 64 && REF_HANDLE.test(v);

/** What a tool does (plan 2.1 / 3.1). The run engine, not the tool author, enforces the policy table keyed on this. */
export const CAPABILITIES = ["read_own", "read_untrusted", "compute", "write_artifact", "write_domain", "write_money", "egress"] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** Data classes (plan 3.5): D0 public, D1 centre aggregates, D2 pseudonymised student rows, D3 identifiers. Ordered by sensitivity. */
export const DATA_CLASSES = ["D0", "D1", "D2", "D3"] as const;
export type DataClass = (typeof DATA_CLASSES)[number];
export const dataRank = (d: DataClass): number => DATA_CLASSES.indexOf(d);
export const maxData = (a: readonly DataClass[]): DataClass => a.reduce<DataClass>((m, d) => (dataRank(d) > dataRank(m) ? d : m), "D0");

/** Taint labels (plan 3.3): trusted (user, system, scoped DB rows), semi (centre-staff text), untrusted (web, uploads, student/parent free text). */
export const TAINT_LABELS = ["trusted", "semi", "untrusted"] as const;
export type TaintLabel = (typeof TAINT_LABELS)[number];

/** Run modes decide which tools are offered (plan 2.1 e, 3.4). */
export const RUN_MODES = ["chat", "scheduled", "quarantine"] as const;
export type RunMode = (typeof RUN_MODES)[number];

/** Model tiers (plan 2.3). `code` means a deterministic evaluator, no model call. */
export const MODEL_TIERS = ["flash", "pro", "code"] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];
