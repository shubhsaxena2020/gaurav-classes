import Link from "next/link";
import { Hand, Loader2, CheckCircle2, Hourglass } from "lucide-react";
import { Badge, Card } from "@/components/ui";
import { statusBadge } from "@/components/harness/workspace/reducer";
import { skillById } from "@/components/harness/workspace/skills";
import { BOARD_COLUMNS, groupRuns, type BoardColumnId, type BoardRun } from "./board-model";

const when = (iso: string) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
const titleOf = (purpose: string) => (purpose.startsWith("skill:") ? (skillById(purpose.slice(6))?.title ?? "Skill run") : purpose || "Run");
const ICON: Record<BoardColumnId, typeof Hand> = { queued: Hourglass, running: Loader2, needs_you: Hand, done: CheckCircle2 };

/** Read-only board of the caller's own runs, grouped by what the WP-02 runtime says. Opening a run goes to the workspace, where the Confirm card is the only place anything is approved. */
export function RunsBoard({ runs }: { runs: readonly BoardRun[] }) {
  const g = groupRuns(runs);
  return (
    <div className="grid gap-4 pb-24 sm:grid-cols-2 lg:pb-0 xl:grid-cols-4" data-testid="runs-board">
      {BOARD_COLUMNS.map((c) => {
        const Icon = ICON[c.id];
        const list = g[c.id];
        return (
          <section key={c.id} aria-labelledby={`col-${c.id}`} className="min-w-0 space-y-3" data-testid={`board-col-${c.id}`}>
            <h2 id={`col-${c.id}`} className="flex items-center gap-2 text-sm font-bold">
              <Icon className={c.id === "needs_you" ? "size-4 text-warn" : "size-4 text-brand"} aria-hidden />
              {c.title}
              <Badge tone={c.id === "needs_you" && list.length > 0 ? "warn" : "neutral"} data-testid={`board-count-${c.id}`}>
                {list.length}
                <span className="sr-only"> {list.length === 1 ? "run" : "runs"}</span>
              </Badge>
            </h2>
            {list.length === 0 ? (
              <Card className="p-4">
                <p className="text-sm text-muted">{c.empty}</p>
              </Card>
            ) : (
              <ul className="space-y-2">
                {list.map((r) => {
                  const b = statusBadge(r.status, r.stopReason);
                  return (
                    <li key={r.runId}>
                      <Link
                        href={`/harness?run=${r.runId}`}
                        className="flex min-h-12 items-center justify-between gap-3 rounded-xl border border-line bg-surface px-3 py-2 hover:border-brand/40 hover:bg-brand-tint"
                        data-testid="board-run"
                        data-run={r.runId}
                      >
                        <span className="min-w-0">
                          <span className="block break-words text-sm font-semibold">{titleOf(r.purpose)}</span>
                          <span className="block text-xs text-muted">{when(r.createdAt)}</span>
                        </span>
                        <Badge tone={b.tone} className="max-w-[48%] shrink-0 whitespace-normal">{b.label}</Badge>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

