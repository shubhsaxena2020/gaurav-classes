import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { harnessEnabled } from "@/server/harness/core/enabled";
import { getDb } from "@/db";
import { requirePage } from "@/lib/auth";
import { Workspace } from "@/components/harness/workspace/workspace";
import { skillsFor } from "@/components/harness/workspace/skills";
import { PageHeader } from "@/components/ui";
import { parseRunParam } from "@/components/harness/board/board-model";
import { listRecentRuns, readGate } from "@/server/harness/workspace/queries";
import type { WorkspaceSnapshot } from "@/actions/harness";
import { demoExecutorEnabled } from "@/server/harness/workspace/demo-executor";
import { executorAvailable } from "@/server/harness/runtime/wiring";

export const metadata: Metadata = { title: "Workspace" };
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Workspace-lite (WP-09): start a skill from a typed form, watch its steps, approve anything that needs your OK, see the result.
 * The run itself is driven by the WP-02 endpoints from the browser; this page only loads the lists. `assistant.use` is the same
 * permission the run endpoints demand, and each skill is hidden unless the role also holds the permission of the page it stands for.
 */
export default async function WorkspacePage({ searchParams }: { searchParams: Promise<{ skill?: string; run?: string }> }) {
  if (!harnessEnabled()) notFound();
  const { skill, run } = await searchParams;
  const user = await requirePage("assistant.use");
  const available = executorAvailable();
  let initial: WorkspaceSnapshot | null = null;
  try {
    if (!available) throw new Error("unavailable");
    const db = await getDb();
    initial = { actorId: user.id, runs: await listRecentRuns(db, user.id, user.role), gate: await readGate(db) };
  } catch {
    // The harness tables are not in this database (or it is unreachable): the client shows a clear error with a retry.
    initial = null;
  }
  return (
    <>
      <PageHeader title="Workspace" subtitle="Start a task, watch it work, and approve anything before it is saved. English only. Runs are yours alone." />
      <Workspace skills={available ? skillsFor(user.role) : []} initial={initial} simulated={demoExecutorEnabled()} available={available} openSkill={skill} linkedRun={parseRunParam(run)} />
    </>
  );
}
