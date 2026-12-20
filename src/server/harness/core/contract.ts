/**
 * Harness contract v0 (frozen with WP-06; see docs/harness/CONTRACT-v0.md).
 * Pure types, zod schemas and tiny pure helpers. No DB, no env, no I/O.
 */
import { z } from "zod";
import { PERMISSIONS, type Role } from "@/lib/permissions";
import { DATA_CLASSES, dataRank, maxData, type Capability, type DataClass, type TaintLabel } from "./ids";

export const CONTRACT_VERSION = 0;

// ---------------------------------------------------------------------------------------------
// 1. Authority: persist WHO and WHY, never a copy of session scope (C-03)
// ---------------------------------------------------------------------------------------------
/** What a run row stores. Rights are NOT in here: they are re-loaded at every claim/read/effect/SSE connect/download. */
export const ActorRefSchema = z.object({
  actorId: z.string().uuid(),
  /** Why this run exists, e.g. "chat", "scheduled:weekly_digest". Scheduled purposes need explicitly authorised recipients. */
  purpose: z.string().min(1).max(64),
  /** Immutable references to the inputs the run was started from (message ids, artifact ids, form ids). Never raw text. */
  inputRefs: z.array(z.string().min(1).max(80)).max(32),
});
export type ActorRef = z.infer<typeof ActorRefSchema>;

/** Freshly loaded rights for one actor at one moment. Produced by an `AuthorityLoader`; never stored authoritatively. */
export type Authority = {
  actorId: string;
  role: Role;
  /** False when the account was disabled or the centre/feature flag is off. */
  active: boolean;
  branchIds: string[];
  all: boolean;
  /** Epoch ms of the load. Callers re-load rather than cache beyond one operation. */
  loadedAt: number;
};
/** Implemented by WP-02 over the DB. `null` means the actor no longer exists: treat as denied. */
export type AuthorityLoader = (actorId: string) => Promise<Authority | null>;

/**
 * Permission check that DENIES unknown or unconfigured permissions (no coarse fallback). `can()` from lib/permissions
 * throws on an unknown key; the harness must never reach it with one.
 */
export function authorizePerm(role: string | null | undefined, perm: string): boolean {
  if (!role || typeof perm !== "string") return false;
  if (!Object.hasOwn(PERMISSIONS, perm)) return false;
  const allowed = (PERMISSIONS as Record<string, readonly string[]>)[perm];
  return Array.isArray(allowed) && allowed.length > 0 && allowed.includes(role);
}
export const isKnownPermission = (perm: string): boolean => Object.hasOwn(PERMISSIONS, perm);

/** Authorisation for one effect: active account AND a known permission held by the role. */
export function authorizeEffect(auth: Authority | null, perm: string): boolean {
  return !!auth && auth.active && authorizePerm(auth.role, perm);
}

// ---------------------------------------------------------------------------------------------
// 2. Provenance / lineage: carried OUTSIDE the model (C-02)
// ---------------------------------------------------------------------------------------------
export type Lineage = {
  /** Strongest-risk label seen on anything this value derives from. */
  label: TaintLabel;
  /** Highest data class it derives from. */
  data: DataClass;
  /** Ids of sources/steps/artifacts/handles it derives from (parent steps, model choices, lookups, summaries, memory). */
  from: readonly string[];
};
export const CLEAN: Lineage = { label: "trusted", data: "D0", from: [] };
const LABEL_RANK: Record<TaintLabel, number> = { trusted: 0, semi: 1, untrusted: 2 };
export const worstLabel = (a: TaintLabel, b: TaintLabel): TaintLabel => (LABEL_RANK[a] >= LABEL_RANK[b] ? a : b);
export function mergeLineage(...ls: readonly Lineage[]): Lineage {
  return { label: ls.reduce<TaintLabel>((m, l) => worstLabel(m, l.label), "trusted"), data: maxData(ls.map((l) => l.data)), from: [...new Set(ls.flatMap((l) => l.from))].sort() };
}
/** Anything a reader or model chose from untrusted/semi input stays influenced: choices inherit the input's lineage. */
export const isInfluenced = (l: Lineage): boolean => l.label !== "trusted";

// ---------------------------------------------------------------------------------------------
// 3. Cumulative effects across a run (capability classes, not per-call)
// ---------------------------------------------------------------------------------------------
export type EffectLedger = {
  readonly counts: Readonly<Record<Capability, number>>;
  /** Run has read untrusted or semi-trusted content (directly or via lineage). */
  readonly sawUntrusted: boolean;
  /** Run has held D2/D3 data. */
  readonly heldPrivate: boolean;
  /** Run is in a mode where reader-influenced content exists; domain/money writes stay blocked for the rest of the run (no field-level exception). */
  readonly influenced: boolean;
};
export const emptyLedger = (): EffectLedger => ({ counts: { read_own: 0, read_untrusted: 0, compute: 0, write_artifact: 0, write_domain: 0, write_money: 0, egress: 0 }, sawUntrusted: false, heldPrivate: false, influenced: false });
/** Pure: returns a new ledger after an effect with the given capability and result lineage. */
export function recordEffect(l: EffectLedger, capability: Capability, lineage: Lineage): EffectLedger {
  const sawUntrusted = l.sawUntrusted || capability === "read_untrusted" || lineage.label === "untrusted";
  return {
    counts: { ...l.counts, [capability]: l.counts[capability] + 1 },
    sawUntrusted,
    heldPrivate: l.heldPrivate || dataRank(lineage.data) >= dataRank("D2"),
    influenced: l.influenced || isInfluenced(lineage),
  };
}

// ---------------------------------------------------------------------------------------------
// 4. Budgets, cancellation, deadlines
// ---------------------------------------------------------------------------------------------
export const BudgetSchema = z.object({
  steps: z.number().int().min(0),
  modelCalls: z.number().int().min(0),
  proCalls: z.number().int().min(0),
  webCalls: z.number().int().min(0),
  /** Wall-clock milliseconds left for the run. */
  wallMs: z.number().int().min(0),
});
export type Budget = z.infer<typeof BudgetSchema>;
export const BUDGET_KEYS = ["steps", "modelCalls", "proCalls", "webCalls", "wallMs"] as const satisfies readonly (keyof Budget)[];
/** Pure reservation: returns the reduced budget, or the keys that would go negative. Never mutates. */
export function reserve(b: Budget, want: Partial<Budget>): { ok: true; left: Budget } | { ok: false; exceeded: (keyof Budget)[] } {
  const exceeded = BUDGET_KEYS.filter((k) => (want[k] ?? 0) > b[k]);
  if (exceeded.length) return { ok: false, exceeded };
  const left = { ...b };
  for (const k of BUDGET_KEYS) left[k] = b[k] - (want[k] ?? 0);
  return { ok: true, left };
}

export type Deadline = { /** Epoch ms after which no new effect may start. */ at: number; signal: AbortSignal };
export const msLeft = (d: Deadline, now = Date.now()): number => Math.max(0, d.at - now);
export const isCancelled = (d: Deadline, now = Date.now()): boolean => d.signal.aborted || now >= d.at;

// ---------------------------------------------------------------------------------------------
// 5. Typed outcomes (no exceptions as control flow)
// ---------------------------------------------------------------------------------------------
export const OUTCOME_ERROR_CODES = ["invalid_input", "invalid_output", "tool_failed", "provider_failed", "conflict", "not_found"] as const;
export type OutcomeErrorCode = (typeof OUTCOME_ERROR_CODES)[number];
export type DenyReason = "permission" | "mode" | "taint" | "trifecta" | "cap" | "authority" | "outbound_policy" | "unknown_tool" | "unknown_permission";
export type Outcome<O = unknown> =
  | { status: "ok"; output: O; lineage: Lineage }
  | { status: "needs_input"; question: string; options: string[] }
  | { status: "needs_confirm"; pendingId: string; /** What will change, typed and immutable: bound to pendingId by the engine, shown by the UI, and the only preview an approval refers to. */ changes?: { label: string; value: string }[] }
  | { status: "denied"; reason: DenyReason }
  | { status: "budget_exceeded"; exceeded: (keyof Budget)[] }
  | { status: "cancelled" }
  | { status: "deadline" }
  | { status: "error"; code: OutcomeErrorCode; message: string; retryable: boolean };
export const isTerminalFailure = (o: Outcome): boolean => o.status === "denied" || o.status === "budget_exceeded" || o.status === "cancelled" || o.status === "deadline" || o.status === "error";

// ---------------------------------------------------------------------------------------------
// 6. Artifacts: references plus a per-artifact sensitivity/ACL manifest (C-03)
// ---------------------------------------------------------------------------------------------
export const ArtifactRefSchema = z.object({ artifactId: z.string().regex(/^art_[0-9a-f-]{36}$/), kind: z.enum(["pdf", "docx", "xlsx", "pptx", "csv", "html", "png", "svg", "json"]), bytes: z.number().int().min(0).max(50_000_000), name: z.string().min(1).max(120) });
export type ArtifactRef = z.infer<typeof ArtifactRefSchema>;

/** Audience is always a list of actors. Role-wide shares are only allowed for D0/D1 content. */
export const ArtifactAclSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("actors"), actorIds: z.array(z.string().uuid()).min(1).max(200) }),
  z.object({ kind: z.literal("role"), role: z.enum(["super_admin", "branch_admin", "teacher"]) }),
]);
export const ArtifactManifestSchema = z.object({
  artifactId: ArtifactRefSchema.shape.artifactId,
  ownerActorId: z.string().uuid(),
  runId: z.string().regex(/^run_[0-9a-f-]{36}$/),
  purpose: z.string().min(1).max(64),
  sensitivity: z.enum(DATA_CLASSES),
  acl: ArtifactAclSchema,
  tainted: z.boolean(),
  /** Object-level rights the audience must STILL hold at read time (e.g. "batch:<id>", "student:<id>"). Intersected with current authority. */
  requires: z.array(z.string().min(1).max(80)).max(200),
  expiresAt: z.string().datetime(),
});
export type ArtifactManifest = z.infer<typeof ArtifactManifestSchema>;
/** Structural rule: D2/D3 artifacts may not be shared role-wide, and D3 must expire within 24 h. */
export function manifestProblems(m: ArtifactManifest, now = Date.now()): string[] {
  const p: string[] = [];
  if (m.acl.kind === "role" && dataRank(m.sensitivity) >= dataRank("D2")) p.push("role-wide ACL is not allowed for D2/D3 artifacts");
  if (m.sensitivity === "D3" && Date.parse(m.expiresAt) - now > 24 * 3600_000) p.push("D3 artifacts must expire within 24 hours");
  if (m.acl.kind === "actors" && !m.acl.actorIds.includes(m.ownerActorId)) p.push("owner must be in the ACL");
  return p;
}

// ---------------------------------------------------------------------------------------------
// 7. ONE event envelope shared by the run engine, SSE and the UI
// ---------------------------------------------------------------------------------------------
const Base = { v: z.literal(1), runId: z.string().regex(/^run_[0-9a-f-]{36}$/), seq: z.number().int().min(1), at: z.string().datetime() };
const Short = z.string().max(500);
/** `data` carries only D0/D1/tokenised values. De-tokenisation to names happens at read time for an authorised viewer (3.5). */
export const HarnessEventSchema = z.discriminatedUnion("type", [
  z.object({ ...Base, type: z.literal("run.started"), data: z.object({ purpose: z.string().max(64), mode: z.enum(["chat", "scheduled", "quarantine"]) }) }),
  z.object({ ...Base, type: z.literal("plan.created"), data: z.object({ steps: z.array(z.object({ id: z.string().max(16), goal: Short })).max(20) }) }),
  z.object({ ...Base, type: z.literal("step.started"), data: z.object({ stepId: z.string().max(64), title: Short }) }),
  z.object({ ...Base, type: z.literal("step.progress"), data: z.object({ stepId: z.string().max(64), message: Short, pct: z.number().min(0).max(100).optional() }) }),
  z.object({ ...Base, type: z.literal("tool.called"), data: z.object({ stepId: z.string().max(64), tool: z.string().max(48), version: z.number().int().min(1) }) }),
  z.object({ ...Base, type: z.literal("tool.finished"), data: z.object({ stepId: z.string().max(64), tool: z.string().max(48), status: z.enum(["ok", "needs_input", "needs_confirm", "denied", "budget_exceeded", "cancelled", "deadline", "error"]), ms: z.number().int().min(0) }) }),
  z.object({ ...Base, type: z.literal("input.required"), data: z.object({ question: Short, options: z.array(z.string().max(120)).max(10) }) }),
  z.object({ ...Base, type: z.literal("confirm.required"), data: z.object({ pendingId: z.string().max(64), title: Short, expiresAt: z.string().datetime(), /** Typed change preview (WP-09 H9-04). Missing or empty means the UI must not offer Confirm. */ changes: z.array(z.object({ label: z.string().max(80), value: z.string().max(300) })).max(12).optional() }) }),
  z.object({ ...Base, type: z.literal("artifact.created"), data: z.object({ artifact: ArtifactRefSchema, sensitivity: z.enum(DATA_CLASSES), tainted: z.boolean() }) }),
  z.object({ ...Base, type: z.literal("message"), data: z.object({ text: z.string().max(8000) }) }),
  z.object({ ...Base, type: z.literal("run.completed"), data: z.object({ summary: Short }) }),
  z.object({ ...Base, type: z.literal("run.failed"), data: z.object({ code: z.string().max(40), message: Short }) }),
  z.object({ ...Base, type: z.literal("run.cancelled"), data: z.object({}) }),
]);
export type HarnessEvent = z.infer<typeof HarnessEventSchema>;
export const EVENT_TYPES = HarnessEventSchema.options.map((o) => o.shape.type.value);
/** SSE wire id: `Last-Event-ID` resumes strictly after this seq. */
export const eventSseId = (e: Pick<HarnessEvent, "runId" | "seq">): string => `${e.runId}:${e.seq}`;
export function parseSseId(id: string): { runId: string; seq: number } | null {
  const m = /^(run_[0-9a-f-]{36}):(\d{1,9})$/.exec(id);
  return m ? { runId: m[1], seq: Number(m[2]) } : null;
}

// ---------------------------------------------------------------------------------------------
// 8. Outbound serializer: the ONLY path to any model provider (C-01)
// ---------------------------------------------------------------------------------------------
export const OUTBOUND_PART_KINDS = ["system", "user", "history", "tool_definition", "tool_result", "error", "reader_request", "solver_request"] as const;
export type OutboundPartKind = (typeof OUTBOUND_PART_KINDS)[number];
export type OutboundApproval = { /** Individually approved field path, e.g. "tool_result.top_dues.students[].pending". */ field: string; /** Must equal the request purpose. */ purpose: string };
export type OutboundPart = { kind: OutboundPartKind; text: string; /** Every part must be classified; an unclassified part is denied. */ data: DataClass | undefined; approval?: OutboundApproval };
export type OutboundRequest = { provider: string; purpose: string; parts: readonly OutboundPart[] };
export type SerializedRequest = { provider: string; purpose: string; parts: readonly { kind: OutboundPartKind; text: string }[] };
export class OutboundDenied extends Error {
  constructor(readonly reason: string, readonly partIndex: number) {
    super(`outbound denied: ${reason} (part ${partIndex})`);
  }
}
export interface OutboundSerializer {
  /** Returns exactly what may be sent, or throws OutboundDenied. Fails closed: never returns a partial request. */
  serialize(req: OutboundRequest): SerializedRequest;
}
/**
 * Deny-by-default stub. D0/D1 pass; D2 passes only with an approval whose purpose matches; D3 and anything
 * unclassified are always denied. WP-06a replaces it with the real implementation (tokenisation, approved-field
 * registry, provider approval records) and must keep these denials.
 */
export const denyByDefaultSerializer: OutboundSerializer = {
  serialize(req) {
    req.parts.forEach((p, i) => {
      if (!OUTBOUND_PART_KINDS.includes(p.kind)) throw new OutboundDenied("unknown part kind", i);
      if (p.data === undefined || !DATA_CLASSES.includes(p.data)) throw new OutboundDenied("unclassified data", i);
      if (p.data === "D3") throw new OutboundDenied("D3 never leaves", i);
      if (p.data === "D2" && (!p.approval || p.approval.purpose !== req.purpose || !p.approval.field)) throw new OutboundDenied("D2 needs an approved field for this purpose", i);
    });
    return { provider: req.provider, purpose: req.purpose, parts: req.parts.map((p) => ({ kind: p.kind, text: p.text })) };
  },
};
