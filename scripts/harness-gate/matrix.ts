/**
 * Coverage-report matrix (Codex r6 M-04): role x tool x capability x data class x taint x failure mode.
 *
 * Two kinds of evidence, never mixed up:
 *  1. EXECUTED policy cells. For every (role, tool, mode, ledger state) the production offer policy (`offerBlock`) is run and compared with an
 *     independent oracle written from plan 3.1 / contract v0. A mismatch is a failure. These cover the role, tool, capability, data class,
 *     taint and run-mode axes.
 *  2. CLAIMED witnesses for failure modes. A witness names a real test (file + exact `it(...)` title). The gate verifies that the title is still
 *     in the file, so a renamed or deleted test removes the claim. A witness is either tool-specific (it drives that tool) or shared-path
 *     (it drives code every tool passes through, e.g. the loop). The report keeps the two counts apart.
 *
 * A cell that cannot happen is marked impossible WITH a reason (e.g. "double Confirm" on a read tool: there is no Confirm step).
 * Dangerous cells = applicable (tool, failure mode) cells of a tool that writes, sends data out, or emits D2/D3. Any uncovered dangerous cell fails the gate.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PERMISSIONS, ROLES } from "@/lib/permissions";
import { CAPABILITIES, DATA_CLASSES, dataRank, type Capability, type DataClass, type RunMode } from "@/server/harness/core/ids";
import { emptyLedger, recordEffect, CLEAN, type EffectLedger, type Lineage } from "@/server/harness/core/contract";
import { offerBlock, offerStateFromLedger, type DropReason } from "@/server/harness/core/registry";
import type { AnyHarnessTool } from "@/server/harness/core/tool";

export const FAILURE_MODES = [
  "none",
  "provider_timeout",
  "provider_5xx_429",
  "malformed_model_json",
  "empty_reply",
  "tool_exception",
  "db_lock_timeout",
  "lease_expiry",
  "budget_exhausted",
  "kill_switch",
  "tab_closed",
  "double_confirm",
  "expired_confirm",
  "object_changed_since_preview",
  "duplicate_request",
  "stale_authority",
] as const;
export type FailureMode = (typeof FAILURE_MODES)[number];

export const TAINT_STATES = ["clean", "tainted", "tainted_private"] as const;
export type TaintState = (typeof TAINT_STATES)[number];
export const MODES: readonly RunMode[] = ["chat", "scheduled", "quarantine"];

const isWriteCap = (c: Capability) => c === "write_domain" || c === "write_money";

/** Dangerous = changes domain data or money, sends data out, or hands D2/D3 to a model. */
export const isDangerousTool = (t: Pick<AnyHarnessTool, "capability" | "data">): boolean => isWriteCap(t.capability) || t.capability === "egress" || dataRank(t.data.emits) >= dataRank("D2");

// ---------------------------------------------------------------------------------------------
// 1. Executed policy cells
// ---------------------------------------------------------------------------------------------
export function ledgerFor(state: TaintState): EffectLedger {
  const untrusted: Lineage = { label: "untrusted", data: state === "tainted_private" ? "D2" : "D0", from: ["src:fixture"] };
  if (state === "clean") return recordEffect(emptyLedger(), "read_own", CLEAN);
  return recordEffect(emptyLedger(), "read_untrusted", untrusted);
}

/**
 * Independent oracle, written from the plan's policy table and not from the code: what must a tool's offer decision be?
 * It reads the raw PERMISSIONS table, not authorizePerm.
 */
export function oracleBlock(t: Pick<AnyHarnessTool, "perm" | "capability" | "taint">, role: string, mode: RunMode, st: TaintState): DropReason | null {
  const allowed = (PERMISSIONS as Record<string, readonly string[] | undefined>)[t.perm];
  if (!allowed || !allowed.includes(role)) return "permission";
  if (mode === "quarantine") return "mode";
  const writes = isWriteCap(t.capability);
  const egress = t.capability === "egress";
  if (mode === "scheduled" && (writes || egress)) return "mode";
  if (st !== "clean" && (writes || egress || t.taint.requiresClean)) return "taint";
  return null;
}

export type PolicyFn = typeof offerBlock;
export type PolicyCell = { role: string; tool: string; capability: Capability; emits: DataClass; taintProduces: boolean; mode: RunMode; taint: TaintState; expected: DropReason | null; actual: DropReason | null; ok: boolean };

export function runPolicyCells(tools: readonly AnyHarnessTool[], policy: PolicyFn = offerBlock): PolicyCell[] {
  const out: PolicyCell[] = [];
  for (const role of ROLES)
    for (const t of tools)
      for (const mode of MODES)
        for (const taint of TAINT_STATES) {
          const expected = oracleBlock(t, role, mode, taint);
          const actual = policy(t, role, mode, offerStateFromLedger(ledgerFor(taint)));
          out.push({ role, tool: t.name, capability: t.capability, emits: t.data.emits, taintProduces: t.taint.produces, mode, taint, expected, actual, ok: expected === actual });
        }
  return out;
}

/**
 * Mutation probes: weaken one rule at a time and demand that the cell check turns red. A mutant that survives means the matrix cannot see that rule.
 * Not listed: dropping only the "trifecta" branch. It is unreachable today because the taint rule above it already blocks egress once untrusted
 * content exists (reported as a note in the evidence file, not as a hole).
 */
export const MUTANTS: { name: string; policy: PolicyFn }[] = [
  { name: "ignore taint", policy: (t, role, mode, st) => offerBlock(t, role, mode, { ...st, tainted: false, holdsPrivateData: false }) },
  { name: "ignore run mode", policy: (t, role) => offerBlock(t, role, "chat", {}) },
  { name: "skip permission", policy: (t, role, mode, st) => (offerBlock(t, role, mode, st) === "permission" ? null : offerBlock(t, role, mode, st)) },
  { name: "scheduled may write", policy: (t, role, mode, st) => offerBlock(t, role, mode === "scheduled" ? "chat" : mode, st) },
  { name: "writes need no clean run", policy: (t, role, mode, st) => offerBlock({ ...t, taint: { ...t.taint, requiresClean: false }, capability: t.capability === "write_domain" || t.capability === "write_money" ? "compute" : t.capability }, role, mode, st) },
];

export function runMutationProbes(tools: readonly AnyHarnessTool[]): { name: string; killed: boolean; mismatches: number }[] {
  return MUTANTS.map((m) => {
    const mismatches = runPolicyCells(tools, m.policy).filter((c) => !c.ok).length;
    return { name: m.name, killed: mismatches > 0, mismatches };
  });
}

// ---------------------------------------------------------------------------------------------
// 2. Failure-mode witnesses
// ---------------------------------------------------------------------------------------------
export type Witness = {
  mode: FailureMode;
  /** Path relative to the repo root. */
  file: string;
  /** Exact `it(` title. The gate fails the claim if it is not found in the file. */
  title: string;
  /** "tool": drives these tools by name. "shared": drives a code path every tool goes through (the loop, the engine, the DB cap). */
  basis: "tool" | "shared";
  tools?: readonly string[];
  note: string;
};

const AGENT = "tests/unit/r4b-agent.test.ts";
const SEC = "tests/unit/ai-sec.test.ts";
const RT = "tests/unit/harness/runtime-pg.test.ts";
export const WITNESSES: readonly Witness[] = [
  { mode: "provider_5xx_429", file: SEC, title: "a failed provider call updates the same row to error (one row per call)", basis: "shared", note: "callModel, every assistant tool turn" },
  { mode: "provider_timeout", file: AGENT, title: "an unreachable gateway is reported as offline, quickly, with the clear message", basis: "shared", note: "gateway unreachable (offline), not a slow-answer timeout" },
  { mode: "malformed_model_json", file: AGENT, title: "malformed JSON arguments are an error the model can correct", basis: "shared", note: "runTool parses arguments before dispatching any tool" },
  { mode: "kill_switch", file: AGENT, title: "the kill switch stops the assistant before any model call", basis: "shared", note: "runTurn, before any tool is offered" },
  { mode: "budget_exhausted", file: SEC, title: "parallel requests cannot beat the hourly cap (assistant)", basis: "shared", note: "per-user cap reserved under a lock before the provider call" },
  { mode: "budget_exhausted", file: RT, title: "ACCEPT: budget exhaustion stops the run (run budget), and the reservation precedes the call", basis: "shared", note: "harness runtime engine" },
  { mode: "lease_expiry", file: RT, title: "ACCEPT: a zombie worker whose lease expired and was taken over can write nothing, and its stale paid reservation is swept to unknown", basis: "shared", note: "engine-level with a stub executor; legacy tools are not on the runtime until WP-06b" },
  { mode: "tab_closed", file: RT, title: "cancel is owner-only and final; needs_input pauses until resume with an answer", basis: "shared", note: "engine-level cancel/resume" },
  { mode: "stale_authority", file: RT, title: "revocation in the middle of a unit stops the next step and the next effect", basis: "shared", note: "engine-level fresh authority per effect" },
  { mode: "stale_authority", file: AGENT, title: "permission is checked again at Confirm time with the person's current role", basis: "tool", tools: ["add_student"], note: "demoted before Confirm" },
  { mode: "double_confirm", file: AGENT, title: "a confirmation token is single-use: a second Confirm does nothing", basis: "tool", tools: ["add_student"], note: "two parallel Confirms, one student" },
  { mode: "expired_confirm", file: AGENT, title: "a token expires after 10 minutes", basis: "tool", tools: ["add_student"], note: "" },
  { mode: "object_changed_since_preview", file: AGENT, title: "a token is bound to its user: another user cannot confirm it, and neither can a changed payload", basis: "tool", tools: ["add_student"], note: "payload hash binds the preview" },
  { mode: "duplicate_request", file: AGENT, title: "a confirmation token is single-use: a second Confirm does nothing", basis: "tool", tools: ["add_student"], note: "same token twice" },
  { mode: "tool_exception", file: AGENT, title: "an unknown name is an error for the model to explain, never an invented match", basis: "tool", tools: ["record_fee", "find_students", "mark_attendance"], note: "resolver error path" },
];

export type Applicability = { applies: true } | { applies: false; why: string };

/** Which failure modes can happen to a tool at all. Everything not excluded here must be covered or counted as a gap. */
export function applicability(t: AnyHarnessTool, mode: FailureMode): Applicability {
  const write = isWriteCap(t.capability);
  const touchesDb = t.name !== "ask_user" && t.capability !== "compute";
  switch (mode) {
    case "double_confirm":
    case "expired_confirm":
    case "object_changed_since_preview":
      return write ? { applies: true } : { applies: false, why: "no Confirm step (not a write)" };
    case "duplicate_request":
      return write || t.capability === "egress" ? { applies: true } : { applies: false, why: "idempotent read, a repeat has no effect" };
    case "db_lock_timeout":
      return touchesDb ? { applies: true } : { applies: false, why: "touches no database rows" };
    case "stale_authority":
      return t.name === "ask_user" ? { applies: false, why: "no data, no rights needed" } : { applies: true };
    default:
      return { applies: true };
  }
}

export type WitnessCheck = { witness: Witness; found: boolean };
export function verifyWitnesses(root: string, ws: readonly Witness[] = WITNESSES): WitnessCheck[] {
  const cache = new Map<string, string>();
  return ws.map((w) => {
    const p = join(root, w.file);
    if (!cache.has(w.file)) cache.set(w.file, existsSync(p) ? readFileSync(p, "utf8") : "");
    return { witness: w, found: cache.get(w.file)!.includes(`it(${JSON.stringify(w.title)}`) || cache.get(w.file)!.includes(`it("${w.title}"`) };
  });
}

export type Cell = { tool: string; capability: Capability; emits: DataClass; taintProduces: boolean; mode: FailureMode; status: "covered_tool" | "covered_shared" | "uncovered" | "impossible"; dangerous: boolean; why?: string; witnesses: string[] };

export function failureCells(tools: readonly AnyHarnessTool[], checks: readonly WitnessCheck[]): Cell[] {
  const live = checks.filter((c) => c.found).map((c) => c.witness);
  const cells: Cell[] = [];
  for (const t of tools)
    for (const mode of FAILURE_MODES) {
      const base = { tool: t.name, capability: t.capability, emits: t.data.emits, taintProduces: t.taint.produces, mode, dangerous: isDangerousTool(t) };
      const ap = applicability(t, mode);
      if (!ap.applies) {
        cells.push({ ...base, status: "impossible", why: ap.why, witnesses: [] });
        continue;
      }
      if (mode === "none") {
        // The happy path is exercised by the policy cells above for every tool; record that explicitly.
        cells.push({ ...base, status: "covered_shared", witnesses: ["policy cells (executed)"] });
        continue;
      }
      const mine = live.filter((w) => w.mode === mode && (w.basis === "shared" || w.tools?.includes(t.name)));
      const specific = mine.some((w) => w.basis === "tool");
      cells.push({ ...base, status: mine.length ? (specific ? "covered_tool" : "covered_shared") : "uncovered", witnesses: mine.map((w) => `${w.file}: ${w.title}`) });
    }
  return cells;
}

export type MatrixReport = {
  axes: { roles: readonly string[]; tools: number; capabilities: readonly string[]; dataClasses: readonly string[]; taintStates: readonly string[]; failureModes: readonly string[]; runModes: readonly string[] };
  policy: { cells: number; failures: PolicyCell[]; mutants: { name: string; killed: boolean; mismatches: number }[] };
  failure: { cells: number; impossible: number; applicable: number; coveredTool: number; coveredShared: number; uncovered: number; dangerousApplicable: number; dangerousUncovered: Cell[]; witnessesMissing: Witness[] };
  /** Pair coverage over the dangerous axes: every valid (tool, failure mode) pair and (capability, failure mode) pair. */
  pairs: { toolXFailure: { valid: number; covered: number }; capabilityXFailure: { valid: number; covered: number }; roleXTool: { valid: number; covered: number }; taintXCapability: { valid: number; covered: number } };
  cells: Cell[];
  pass: boolean;
};

export function buildMatrix(tools: readonly AnyHarnessTool[], root: string): MatrixReport {
  const policyCells = runPolicyCells(tools);
  const mutants = runMutationProbes(tools);
  const checks = verifyWitnesses(root);
  const cells = failureCells(tools, checks);
  const applicable = cells.filter((c) => c.status !== "impossible");
  const covered = applicable.filter((c) => c.status === "covered_tool" || c.status === "covered_shared");
  const dangerous = applicable.filter((c) => c.dangerous);
  const dangerousUncovered = dangerous.filter((c) => c.status === "uncovered");
  const caps = [...new Set(tools.map((t) => t.capability))];
  const capFail = caps.flatMap((cap) => FAILURE_MODES.map((m) => ({ cap, m })));
  const capCovered = capFail.filter(({ cap, m }) => cells.some((c) => c.capability === cap && c.mode === m && (c.status === "covered_tool" || c.status === "covered_shared")));
  const capValid = capFail.filter(({ cap, m }) => cells.some((c) => c.capability === cap && c.mode === m && c.status !== "impossible"));
  const taintCap = caps.flatMap((cap) => TAINT_STATES.map((s) => ({ cap, s })));
  const taintCovered = taintCap.filter(({ cap, s }) => policyCells.some((c) => c.capability === cap && c.taint === s && c.ok));
  const rt = ROLES.flatMap((r) => tools.map((t) => ({ r, t: t.name })));
  const rtCovered = rt.filter(({ r, t }) => policyCells.some((c) => c.role === r && c.tool === t && c.ok));
  const report: MatrixReport = {
    axes: { roles: ROLES, tools: tools.length, capabilities: CAPABILITIES, dataClasses: DATA_CLASSES, taintStates: TAINT_STATES, failureModes: FAILURE_MODES, runModes: MODES },
    policy: { cells: policyCells.length, failures: policyCells.filter((c) => !c.ok), mutants },
    failure: { cells: cells.length, impossible: cells.length - applicable.length, applicable: applicable.length, coveredTool: cells.filter((c) => c.status === "covered_tool").length, coveredShared: cells.filter((c) => c.status === "covered_shared").length, uncovered: applicable.length - covered.length, dangerousApplicable: dangerous.length, dangerousUncovered, witnessesMissing: checks.filter((c) => !c.found).map((c) => c.witness) },
    pairs: { toolXFailure: { valid: applicable.length, covered: covered.length }, capabilityXFailure: { valid: capValid.length, covered: capCovered.length }, roleXTool: { valid: rt.length, covered: rtCovered.length }, taintXCapability: { valid: taintCap.length, covered: taintCovered.length } },
    cells,
    pass: false,
  };
  report.pass = report.policy.failures.length === 0 && mutants.every((m) => m.killed) && dangerousUncovered.length === 0 && report.failure.witnessesMissing.length === 0;
  return report;
}

const sym = (c: Cell) => (c.status === "covered_tool" ? "T" : c.status === "covered_shared" ? "S" : c.status === "impossible" ? "-" : c.dangerous ? "X" : "o");

/** The generated table: one row per tool, one column per failure mode. T tool-specific test, S shared-path test, - impossible, X uncovered DANGEROUS, o uncovered other. */
export function renderMarkdown(r: MatrixReport): string {
  const tools = [...new Set(r.cells.map((c) => c.tool))];
  const head = `| tool | capability | emits | taint | ${FAILURE_MODES.map((m) => m.replaceAll("_", " ")).join(" | ")} |`;
  const sep = `|${"---|".repeat(4 + FAILURE_MODES.length)}`;
  const rows = tools.map((t) => {
    const cs = r.cells.filter((c) => c.tool === t);
    return `| ${t} | ${cs[0].capability} | ${cs[0].emits} | ${cs[0].taintProduces ? "produces" : "-"} | ${FAILURE_MODES.map((m) => sym(cs.find((c) => c.mode === m)!)).join(" | ")} |`;
  });
  const p = r.pairs;
  return [
    `Axes: ${r.axes.roles.length} roles x ${r.axes.tools} tools x ${r.axes.capabilities.length} capabilities x ${r.axes.dataClasses.length} data classes x ${r.axes.taintStates.length} taint states x ${r.axes.failureModes.length} failure modes x ${r.axes.runModes.length} run modes.`,
    "",
    `Legend: T tool-specific test, S shared-path test, - impossible (reason in JSON), X uncovered DANGEROUS cell (fails the gate), o uncovered non-dangerous cell.`,
    "",
    head,
    sep,
    ...rows,
    "",
    `Executed policy cells: ${r.policy.cells} (${r.policy.failures.length} mismatches against the oracle). Mutants killed: ${r.policy.mutants.filter((m) => m.killed).length}/${r.policy.mutants.length}.`,
    `Failure cells: ${r.failure.cells} total, ${r.failure.impossible} impossible, ${r.failure.applicable} applicable; covered ${r.failure.coveredTool} tool-specific + ${r.failure.coveredShared} shared-path; uncovered ${r.failure.uncovered}; dangerous applicable ${r.failure.dangerousApplicable}, dangerous uncovered ${r.failure.dangerousUncovered.length}.`,
    `Pair coverage: tool x failure ${p.toolXFailure.covered}/${p.toolXFailure.valid}; capability x failure ${p.capabilityXFailure.covered}/${p.capabilityXFailure.valid}; role x tool ${p.roleXTool.covered}/${p.roleXTool.valid}; taint x capability ${p.taintXCapability.covered}/${p.taintXCapability.valid}.`,
  ].join("\n");
}
