import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { harnessEnabled } from "@/server/harness/core/enabled";
import { requirePage } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import { RunsBoard } from "@/components/harness/board/runs-board";
import type { BoardRun } from "@/components/harness/board/board-model";

export const metadata: Metadata = { title: "Runs board (fixture)" };
export const dynamic = "force-dynamic";

const at = (m: number) => new Date(Date.UTC(2026, 11, 18, 4, 30) - m * 60_000).toISOString();
const FIXTURE: BoardRun[] = [
  { runId: "00000000-0000-4000-8000-000000000001", purpose: "skill:weekly_test", status: "awaiting_input", stopReason: null, createdAt: at(4) },
  { runId: "00000000-0000-4000-8000-000000000002", purpose: "skill:fee_attendance_report", status: "running", stopReason: null, createdAt: at(9) },
  { runId: "00000000-0000-4000-8000-000000000003", purpose: "skill:needs_attention", status: "queued", stopReason: null, createdAt: at(1) },
  { runId: "00000000-0000-4000-8000-000000000004", purpose: "skill:weekly_test", status: "paused", stopReason: null, createdAt: at(30) },
  { runId: "00000000-0000-4000-8000-000000000005", purpose: "skill:needs_attention", status: "completed", stopReason: null, createdAt: at(120) },
  { runId: "00000000-0000-4000-8000-000000000006", purpose: "skill:fee_attendance_report", status: "cancelled", stopReason: null, createdAt: at(200) },
  { runId: "00000000-0000-4000-8000-000000000007", purpose: "skill:weekly_test", status: "killed", stopReason: "kill_switch", createdAt: at(400) },
];

/** Dev-only sample data so the board can be seen and screenshotted without a harness database. 404 in production and unless HARNESS_BOARD_FIXTURE=1. */
export default async function RunsBoardFixturePage() {
  if (!harnessEnabled() || process.env.NODE_ENV === "production" || process.env.HARNESS_BOARD_FIXTURE !== "1") notFound();
  await requirePage("assistant.use");
  return (
    <>
      <PageHeader title="Runs board" subtitle="Sample data (development only). Your assistant runs by state." />
      <RunsBoard runs={FIXTURE} />
    </>
  );
}
