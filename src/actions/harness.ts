"use server";

import { getDb } from "@/db";
import { getUser, requirePerm } from "@/lib/auth";
import { toActionError } from "@/lib/action";
import { can } from "@/lib/permissions";
import { harnessEnabled } from "@/server/harness/core/enabled";
import { launchSkill } from "@/server/harness/workspace/launch";
import { listRecentRuns, readGate, type GateInfo, type RunListItem } from "@/server/harness/workspace/queries";

export type LaunchReply = { ok: true; runId: string } | { ok: false; error: string; fieldErrors?: Record<string, string>; gate?: boolean };
export type WorkspaceSnapshot = { actorId: string; runs: RunListItem[]; gate: GateInfo };

/** Start a skill. Admission (skill, permission, values, plan) lives in `launchSkill`, shared with the start route. */
export async function launchSkillAction(skillId: string, raw: Record<string, unknown>): Promise<LaunchReply> {
  if (!harnessEnabled()) return { ok: false, error: "The workspace is not available in this environment yet." };
  try {
    const u = await requirePerm("assistant.use");
    const r = await launchSkill(u.id, String(skillId), raw && typeof raw === "object" ? raw : {});
    return r.ok ? { ok: true, runId: r.runId } : { ok: false, error: r.error, fieldErrors: r.fieldErrors, gate: r.gate };
  } catch (e) {
    return { ok: false, error: toActionError(e).error ?? "Something went wrong. Please try again." };
  }
}

/** The caller's runs and the gate. `"denied"` (signed out, or no longer allowed) is told apart from `null` (a data failure). */
export async function workspaceSnapshotAction(): Promise<WorkspaceSnapshot | "denied" | null> {
  if (!harnessEnabled()) return null;
  try {
    const u = await getUser();
    if (!u || !can(u.role, "assistant.use")) return "denied";
    const db = await getDb();
    return { actorId: u.id, runs: await listRecentRuns(db, u.id, u.role), gate: await readGate(db) };
  } catch {
    return null;
  }
}
