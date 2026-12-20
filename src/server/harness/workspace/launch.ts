/**
 * The ONLY admission path into a Workspace run (H9-01): a skill id and form values in, a server-compiled plan out. Used by the
 * server action and by the start route, so a hand-built plan cannot reach `startRun`. Authority and the skill's permission are
 * loaded fresh here, never taken from the browser.
 */
import { authorizePerm } from "../core/contract";
import { harnessEnabled } from "../core/enabled";
import { startRun } from "../runtime";
import { executorAvailable, runtimeDeps } from "../runtime/wiring";
import { compileSkill, parseValues, skillById } from "@/components/harness/workspace/skills";

export type LaunchResult = { ok: true; runId: string } | { ok: false; error: string; status: number; fieldErrors?: Record<string, string>; gate?: boolean };

export async function launchSkill(actorId: string, skillId: string, raw: Record<string, unknown>): Promise<LaunchResult> {
  const unavailable = { ok: false as const, status: 503, error: "The workspace is not available in this environment yet." };
  if (!harnessEnabled() || !executorAvailable()) return unavailable;
  const { db, deps, ready } = await runtimeDeps();
  if (!ready) return unavailable;
  const a = await deps.loader(actorId).catch(() => null);
  const skill = skillById(skillId);
  // An unknown skill and a skill this role may not use look the same.
  if (!a || !a.active || !skill || !authorizePerm(a.role, skill.perm)) return { ok: false, status: 403, error: "That skill is not available to you." };
  const parsed = parseValues(skill, raw);
  if (!parsed.ok) return { ok: false, status: 400, error: "Please fix the highlighted fields.", fieldErrors: parsed.fieldErrors };
  const r = await startRun(db, deps, actorId, compileSkill(skill, parsed.values));
  if (r.ok) return { ok: true, runId: r.runId };
  if (r.reason === "gate") return { ok: false, status: 409, gate: true, error: "The emergency stop is on, so nothing new can start. Ask the owner to turn it off." };
  if (r.reason === "too_many_active") return { ok: false, status: 409, error: "Too many runs are going right now. Wait for one to finish or cancel it." };
  if (r.reason === "denied") return { ok: false, status: 403, error: "You are not allowed to start this right now." };
  return { ok: false, status: 400, error: "That could not be started. Check the form and try again." };
}
