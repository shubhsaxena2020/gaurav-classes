/**
 * Runs board model (WP-10, reduced scope per plan A.5). Pure: no React, no I/O. It only GROUPS the status strings the WP-02 runtime
 * already reports (the same ones `statusBadge` in the workspace reducer labels); there is no new state machine and no state is
 * derived from anything but `harness_runs.status`.
 */
export type BoardColumnId = "queued" | "running" | "needs_you" | "done";
export type BoardRun = { runId: string; purpose: string; status: string; stopReason: string | null; createdAt: string };

export const BOARD_COLUMNS: readonly { id: BoardColumnId; title: string; empty: string }[] = [
  { id: "queued", title: "Starting", empty: "Nothing is waiting to start." },
  { id: "running", title: "Running", empty: "Nothing is running." },
  { id: "needs_you", title: "Needs you", empty: "Nothing is waiting for your OK." },
  { id: "done", title: "Finished", empty: "No finished runs yet." },
];

/** `awaiting_input` (a question or an approval) and `paused` (Resume is a person's click) both need the person; any other final status is finished. */
export function columnOf(status: string): BoardColumnId {
  switch (status) {
    case "queued":
      return "queued";
    case "running":
      return "running";
    case "awaiting_input":
    case "paused":
      return "needs_you";
    default:
      return "done";
  }
}

export function groupRuns(runs: readonly BoardRun[]): Record<BoardColumnId, BoardRun[]> {
  const out: Record<BoardColumnId, BoardRun[]> = { queued: [], running: [], needs_you: [], done: [] };
  for (const r of runs) out[columnOf(r.status)].push(r);
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A `?run=` value is only ever used to pick one of the caller's own listed runs, never to read anything by id. */
export const parseRunParam = (v: string | undefined): string | undefined => (v && UUID.test(v) ? v.toLowerCase() : undefined);
