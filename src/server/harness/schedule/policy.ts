/**
 * WP-11 "W0 only": an unattended run may read and compute; it may never write domain data or money, send anything, read untrusted content,
 * or ask for a confirmation nobody is there to give. Enforced in three places that do not trust each other:
 *   1. when a schedule is saved (`planProblems` over the template's plan),
 *   2. when a run is started (the same check on the exact plan handed to the engine),
 *   3. when each step executes (`scheduledStepBlock`, on freshly loaded authority), because tools and permissions can change after the start.
 * The capability list reuses the registry's `offerBlock` (scheduled mode) and then narrows it further.
 */
import { authorizeEffect, authorizePerm, type Authority, type DenyReason } from "../core/contract";
import { offerBlock, type ToolRegistry } from "../core/registry";
import { isWrite, type AnyHarnessTool } from "../core/tool";
import type { Capability } from "../core/ids";
import type { PlanStep } from "../runtime/state";

/** The only capability classes an unattended run may use. */
export const SCHEDULED_CAPABILITIES: readonly Capability[] = ["read_own", "compute"];

/** Why a tool may not run unattended, or null. Pure. */
export function toolBlock(t: AnyHarnessTool, role: string): DenyReason | null {
  const b = offerBlock(t, role, "scheduled");
  if (b === "permission") return "permission";
  if (b) return "mode";
  if (!SCHEDULED_CAPABILITIES.includes(t.capability) || isWrite(t) || typeof t.prepare === "function" || t.taint.requiresClean || t.taint.produces) return "mode";
  return null;
}

/** Every reason a plan may not be scheduled for `role`. Empty means it may. */
export function planProblems(plan: readonly PlanStep[], registry: ToolRegistry, role: string): string[] {
  const out: string[] = [];
  for (const s of plan) {
    const t = registry.get(s.name);
    if (!t) {
      out.push(`${s.id}: unknown tool "${s.name}"`);
      continue;
    }
    const b = toolBlock(t, role);
    if (b === "permission") out.push(`${s.id}: your role may not use ${t.name}`);
    else if (b) out.push(`${s.id}: ${t.name} (${t.capability}) cannot run unattended`);
  }
  return out;
}

/** Execution-time check on this step's freshly loaded authority. Returns the denial, or null when the step may run. */
export function scheduledStepBlock(registry: ToolRegistry, stepName: string, authority: Authority): { tool?: AnyHarnessTool; reason: DenyReason } | null {
  const t = registry.get(stepName);
  if (!t) return { reason: "unknown_tool" };
  const b = toolBlock(t, authority.role);
  if (b) return { tool: t, reason: b };
  if (!authorizePerm(authority.role, t.perm) || !authorizeEffect(authority, t.perm)) return { tool: t, reason: "permission" };
  return null;
}
