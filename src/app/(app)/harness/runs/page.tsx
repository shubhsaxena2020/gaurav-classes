import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { harnessEnabled } from "@/server/harness/core/enabled";
import { getDb } from "@/db";
import { requirePage } from "@/lib/auth";
import { Card, PageHeader, buttonClass } from "@/components/ui";
import { RunsBoard } from "@/components/harness/board/runs-board";
import { listRecentRuns } from "@/server/harness/workspace/queries";

export const metadata: Metadata = { title: "Runs board" };
export const dynamic = "force-dynamic";

/**
 * Runs board (WP-10, reduced): the signed-in person's own runs grouped as Starting / Running / Needs you / Finished. It reads the
 * same list the workspace uses (owner filter and skill-permission filter are in the query), so there is no second state machine and
 * no way to see another person's run. Nothing here changes data: approving still happens only on the workspace Confirm card.
 */
export default async function RunsBoardPage() {
  if (!harnessEnabled()) notFound();
  const user = await requirePage("assistant.use");
  let runs: Awaited<ReturnType<typeof listRecentRuns>> | null = null;
  try {
    runs = await listRecentRuns(await getDb(), user.id, user.role, 50);
  } catch {
    runs = null; // harness tables missing or database unreachable
  }
  return (
    <>
      <PageHeader title="Runs board" subtitle="Your assistant runs by state. Open one to watch it or to approve what it wants to save. English only. Runs are yours alone." actions={<Link href="/harness" className="text-sm font-semibold text-brand underline-offset-2 hover:underline">Back to workspace</Link>} />
      {runs ? (
        <RunsBoard runs={runs} />
      ) : (
        <Card className="space-y-3 p-4" data-testid="board-load-error">
          <p className="text-sm">The board could not load your runs.</p>
          <Link href="/harness/runs" className={buttonClass("secondary", "sm")}>Try again</Link>
        </Card>
      )}
    </>
  );
}
