"use server";

import { getDb } from "@/db";
import { getUser, requirePerm } from "@/lib/auth";
import { toActionError } from "@/lib/action";
import { can } from "@/lib/permissions";
import { compileSkill, parseValues, skillById } from "@/components/harness/workspace/skills";
import { startRun } from "@/server/harness/runtime";
import { runtimeDeps } from "@/server/harness/runtime/wiring";
import { listRecentRuns, readGate, type GateInfo, type RunListItem } from "@/server/harness/workspace/queries";

export type LaunchReply = { ok: true; runId: string } | { ok: false; error: string; fieldErrors?: Record<string, string>; gate?: boolean };
export type WorkspaceSnapshot = { runs: RunListItem[]; gate: GateInfo };

/**
 * Start a skill. The plan is compiled HERE from the skill's own validated form values, never taken from the browser, and the
 * skill's permission is checked again against the signed-in role. `startRun` then loads fresh authority and checks the gate.
 */
export async function launchSkillAction(skillId: string, raw: Record<string, unknown>): Promise<LaunchReply> {
  try {
    const u = await requirePerm("assistant.use");
    const skill = skillById(String(skillId));
    // An unknown skill and a skill this role may not use look the same.
    if (!skill || !can(u.role, skill.perm)) return { ok: false, error: "That skill is not available to you." };
    const parsed = parseValues(skill, raw && typeof raw === "object" ? raw : {});
    if (!parsed.ok) return { ok: false, error: "Please fix the highlighted fields.", fieldErrors: parsed.fieldErrors };
    const { db, deps } = await runtimeDeps();
    const r = await startRun(db, deps, u.id, compileSkill(skill, parsed.values));
    if (r.ok) return { ok: true, runId: r.runId };
    if (r.reason === "gate") return { ok: false, gate: true, error: "The emergency stop is on, so nothing new can start. Ask the owner to turn it off." };
    if (r.reason === "too_many_active") return { ok: false, error: "You already have several runs going. Wait for one to finish or cancel it." };
    if (r.reason === "denied") return { ok: false, error: "You are not allowed to start this right now." };
    return { ok: false, error: "That could not be started. Check the form and try again." };
  } catch (e) {
    return { ok: false, error: toActionError(e).error ?? "Something went wrong. Please try again." };
  }
}

/** The caller's recent runs and the gate, for the lists and the banner. Failures come back as `null`, never as a thrown error. */
export async function workspaceSnapshotAction(): Promise<WorkspaceSnapshot | null> {
  try {
    const u = await getUser();
    if (!u || !can(u.role, "assistant.use")) return null;
    const db = await getDb();
    return { runs: await listRecentRuns(db, u.id), gate: await readGate(db) };
  } catch {
    return null;
  }
}
