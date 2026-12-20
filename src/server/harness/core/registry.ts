/**
 * Tool registry (plan 2.1): validation at registration, role/mode/taint filtering at offer time.
 * The registry never trusts a tool author: capability and schemas are checked structurally.
 */
import { z } from "zod";
import type { Role } from "@/lib/permissions";
import { authorizePerm, isKnownPermission, type EffectLedger } from "./contract";
import { CAPABILITIES, DATA_CLASSES, dataRank, type RunMode, type TaintLabel } from "./ids";
import { isWrite, type AnyHarnessTool } from "./tool";

export const TOOL_NAME = /^[a-z][a-z0-9_]{1,47}$/;
/** DeepSeek tool selection degrades with many tools (plan 2.1 e). */
export const DEFAULT_MAX_TOOLS = 24;

// ---------------------------------------------------------------------------------------------
// Output-schema lint (plan 3.3): no unbounded, unlabelled free text may reach the model.
// ---------------------------------------------------------------------------------------------
type ZAny = z.ZodType & { def: Record<string, unknown> };

const isBounded = (s: ZAny): boolean => {
  const checks = (s.def.checks as { _zod: { def: { check: string } } }[] | undefined) ?? [];
  return checks.some((c) => c._zod.def.check === "max_length" || c._zod.def.check === "length_equals") || checks.some((c) => c._zod.def.check === "string_format" && ["uuid", "guid", "email", "datetime", "date", "time", "ipv4", "ipv6", "ulid", "cuid", "cuid2"].includes((c._zod.def as { format?: string }).format ?? ""));
};

/** Returns the dotted paths of output fields that violate the lint. `unknown`/`any` count as violations. */
export function lintOutputSchema(schema: z.ZodType, path = "$", seen = new Set<unknown>()): string[] {
  const s = schema as ZAny;
  if (seen.has(s)) return [];
  seen.add(s);
  const type = s.def.type as string;
  const meta = (s as z.ZodType).meta() as { taint?: TaintLabel } | undefined;
  switch (type) {
    case "string":
      return meta?.taint || isBounded(s) ? [] : [`${path}: unbounded string (add .max(n) or labelled())`];
    case "unknown":
    case "any":
      return meta?.taint ? [] : [`${path}: ${type} is not allowed in an output schema`];
    case "object": {
      const shape = s.def.shape as Record<string, z.ZodType>;
      return Object.entries(shape).flatMap(([k, v]) => lintOutputSchema(v, `${path}.${k}`, seen));
    }
    case "array":
      return lintOutputSchema(s.def.element as z.ZodType, `${path}[]`, seen);
    case "tuple":
      return (s.def.items as z.ZodType[]).flatMap((v, i) => lintOutputSchema(v, `${path}[${i}]`, seen));
    case "record":
      return [...lintOutputSchema(s.def.keyType as z.ZodType, `${path}{key}`, seen), ...lintOutputSchema(s.def.valueType as z.ZodType, `${path}{}`, seen)];
    case "union":
      return (s.def.options as z.ZodType[]).flatMap((v, i) => lintOutputSchema(v, `${path}|${i}`, seen));
    case "optional":
    case "nullable":
    case "default":
    case "readonly":
    case "nonoptional":
    case "catch":
    case "prefault":
      return lintOutputSchema(s.def.innerType as z.ZodType, path, seen);
    case "pipe":
      return lintOutputSchema(s.def.in as z.ZodType, path, seen);
    case "lazy":
      return lintOutputSchema((s.def.getter as () => z.ZodType)(), path, seen);
    case "custom":
      return [`${path}: custom schema cannot be linted (use a concrete schema)`];
    default:
      return []; // number, boolean, enum, literal, date, null, bigint...
  }
}

export class ToolRegistrationError extends Error {
  constructor(readonly tool: string, readonly problems: string[]) {
    super(`Invalid harness tool "${tool}": ${problems.join("; ")}`);
  }
}

/** Structural validation. Returns every problem found (empty means valid). */
export function validateTool(t: AnyHarnessTool): string[] {
  const p: string[] = [];
  const isZod = (v: unknown) => typeof v === "object" && v !== null && "_zod" in v;
  if (typeof t.name !== "string" || !TOOL_NAME.test(t.name)) p.push("name must be snake_case, 2-48 chars");
  if (typeof t.description !== "string" || t.description.trim().length < 10) p.push("description must be at least 10 characters");
  if (!Number.isInteger(t.version) || t.version < 1) p.push("version must be an integer >= 1");
  if (typeof t.perm !== "string" || !t.perm) p.push("perm is required");
  else if (!isKnownPermission(t.perm)) p.push(`perm "${t.perm}" is not configured in lib/permissions (unknown permissions are denied)`);
  if (!isZod(t.input)) p.push("input schema is required");
  if (!isZod(t.output)) p.push("output schema is required");
  if (!CAPABILITIES.includes(t.capability)) p.push("capability is required and must be a known class");
  if (!t.data || !Array.isArray(t.data.reads) || !DATA_CLASSES.includes(t.data.emits) || !t.data.reads.every((d) => DATA_CLASSES.includes(d))) p.push("data.reads and data.emits (D0..D3) are required");
  if (!t.taint || typeof t.taint.produces !== "boolean") p.push("taint.produces is required");
  if (!t.cost || typeof t.cost.estSeconds !== "number" || !(t.cost.estSeconds >= 0)) p.push("cost.estSeconds is required");
  if (t.concurrency !== "parallel_safe" && t.concurrency !== "serial") p.push("concurrency must be parallel_safe or serial");
  if (typeof t.idempotent !== "boolean") p.push("idempotent is required");
  if (typeof t.run !== "function") p.push("run is required");
  if (CAPABILITIES.includes(t.capability)) {
    if (isWrite(t)) {
      if (typeof t.prepare !== "function") p.push(`${t.capability} tools must define prepare (preview before Confirm)`);
      if (t.idempotent) p.push(`${t.capability} tools cannot be marked idempotent`);
      if (t.taint?.requiresClean !== true) p.push(`${t.capability} tools must set taint.requiresClean`);
      if (t.concurrency !== "serial") p.push(`${t.capability} tools must be serial`);
    }
    if (t.capability === "read_untrusted" && t.taint?.produces !== true) p.push("read_untrusted tools must set taint.produces");
    if (t.capability === "egress" && t.data?.reads.some((d) => dataRank(d) > dataRank("D0"))) p.push("egress tools may only read D0 data");
    if (t.capability === "compute" && t.data && dataRank(t.data.emits) > dataRank("D2")) p.push("compute tools cannot emit D3");
  }
  if (t.data && DATA_CLASSES.includes(t.data.emits) && t.capability !== "write_artifact" && dataRank(t.data.emits) > dataRank("D2") && !t.legacy) p.push("tools may not emit D3 to the model (tokenise identifiers first)");
  if (isZod(t.output)) {
    const lint = lintOutputSchema(t.output);
    const bad = t.legacy ? lint.filter((x) => !/: (unknown|any) is not allowed/.test(x)) : lint;
    p.push(...bad.map((x) => `output ${x}`));
  }
  return p;
}

// ---------------------------------------------------------------------------------------------
// Offer-time policy
// ---------------------------------------------------------------------------------------------
export type OfferState = {
  /** Untrusted content (or tainted free text) has been read in this run. */
  tainted?: boolean;
  /** Private data (D2/D3) is already in the run context. */
  holdsPrivateData?: boolean;
  /** Default 24. */
  maxTools?: number;
};
export type DropReason = "permission" | "mode" | "taint" | "trifecta" | "cap";
/** Offer state derived from the cumulative effect ledger (not from the last call only). */
export const offerStateFromLedger = (l: EffectLedger, maxTools?: number): OfferState => ({ tainted: l.sawUntrusted || l.influenced, holdsPrivateData: l.heldPrivate, maxTools });
export type Offer = { tools: AnyHarnessTool[]; dropped: { name: string; reason: DropReason }[] };

const SCHEDULED_BLOCKED = new Set(["write_domain", "write_money", "egress"]);

/** Reason a tool must not be offered, or null. Pure; the property test pins this against an independent oracle. */
export function offerBlock(t: AnyHarnessTool, role: Role | string, mode: RunMode, st: OfferState = {}): DropReason | null {
  if (!authorizePerm(role, t.perm)) return "permission";
  if (mode === "quarantine") return "mode"; // quarantined readers get no tools at all
  if (mode === "scheduled" && SCHEDULED_BLOCKED.has(t.capability)) return "mode";
  if (st.tainted && (t.capability === "write_domain" || t.capability === "write_money" || t.capability === "egress" || t.taint.requiresClean)) return "taint";
  // Lethal trifecta: private data + untrusted content + egress must never coexist.
  if (t.capability === "egress" && st.holdsPrivateData && st.tainted) return "trifecta";
  return null;
}

export class ToolRegistry {
  private readonly byName = new Map<string, AnyHarnessTool>();

  register(t: AnyHarnessTool): this {
    const problems = validateTool(t);
    if (this.byName.has(t.name)) problems.push("duplicate tool name");
    if (problems.length) throw new ToolRegistrationError(t?.name ?? "(unnamed)", problems);
    this.byName.set(t.name, t);
    return this;
  }
  registerAll(ts: readonly AnyHarnessTool[]): this {
    for (const t of ts) this.register(t);
    return this;
  }
  get(name: string): AnyHarnessTool | undefined {
    return this.byName.get(name);
  }
  has(name: string): boolean {
    return this.byName.has(name);
  }
  /** All tools in deterministic (name) order. */
  all(): AnyHarnessTool[] {
    return [...this.byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  /** What the model may be offered for one call. Execution must re-check with `offerBlock` (permission can change mid-run). */
  offer(role: Role | string, mode: RunMode, st: OfferState = {}): Offer {
    const dropped: Offer["dropped"] = [];
    const ok: AnyHarnessTool[] = [];
    for (const t of this.all()) {
      const r = offerBlock(t, role, mode, st);
      if (r) dropped.push({ name: t.name, reason: r });
      else ok.push(t);
    }
    const cap = st.maxTools ?? DEFAULT_MAX_TOOLS;
    for (const t of ok.slice(cap)) dropped.push({ name: t.name, reason: "cap" });
    return { tools: ok.slice(0, cap), dropped };
  }
}

export function createRegistry(tools: readonly AnyHarnessTool[] = []): ToolRegistry {
  return new ToolRegistry().registerAll(tools);
}
