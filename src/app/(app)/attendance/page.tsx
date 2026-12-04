import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { AlertTriangle, CheckCircle2, ChevronRight } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { attendanceOverviewPage, LOW_ATTENDANCE_PERCENT } from "@/server/attendance";
import { narrow } from "@/server/scope";
import { Badge, Button, Card, EmptyState, Input, LinkButton, PageHeader } from "@/components/ui";

const PAGE_SIZE = 40;

export const metadata: Metadata = { title: "Attendance" };
export const dynamic = "force-dynamic";

export default async function AttendancePage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const q = ((await searchParams).q ?? "").trim().slice(0, 60);
  const user = await requirePath("/attendance");
  const { rows, total } = await attendanceOverviewPage(await getDb(), narrow(scopeOf(user), await selectedBranchId()), undefined, { q, limit: PAGE_SIZE });
  return (
    <>
      <PageHeader title="Attendance" subtitle="Pick a batch and mark today's class. Everyone starts as present." />
      {(total > PAGE_SIZE || q) && (
        <form className="mb-4 flex items-center gap-2" role="search">
          <label className="sr-only" htmlFor="att-q">
            Find a batch
          </label>
          <Input id="att-q" name="q" defaultValue={q} placeholder="Find a batch" className="max-w-xs" />
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </form>
      )}
      {!rows.length ? (
        <EmptyState title={q ? "No batch matches" : "No batches to mark"} body={user.role === "teacher" ? "You are not assigned to any batch yet. Ask an admin to add you to a batch." : "Create a batch first."} />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {rows.map(({ batch, markedToday, lowCount, sessions }) => (
            <li key={batch.id}>
              <Card className="flex h-full flex-col gap-3 p-5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="truncate text-base font-bold">{batch.name}</h2>
                    <p className="text-xs text-muted">
                      {batch.programmeName} &middot; {batch.branchName}
                    </p>
                  </div>
                  {markedToday ? (
                    <Badge tone="ok">
                      <CheckCircle2 className="mr-1 size-3.5" aria-hidden /> Marked today
                    </Badge>
                  ) : (
                    <Badge tone="warn">Not marked today</Badge>
                  )}
                </div>
                <p className="flex items-center gap-2 text-sm text-muted">
                  {lowCount > 0 ? (
                    <>
                      <AlertTriangle className="size-4 text-bad" aria-hidden />
                      <span>
                        <strong className="text-bad">{lowCount}</strong> below {LOW_ATTENDANCE_PERCENT}% this month
                      </span>
                    </>
                  ) : (
                    <span>{sessions} classes marked this month, nobody below {LOW_ATTENDANCE_PERCENT}%</span>
                  )}
                </p>
                <div className="mt-auto flex gap-2">
                  <LinkButton href={`/attendance/${batch.id}`} className="flex-1">
                    {markedToday ? "Review today" : "Mark today"} <ChevronRight className="size-4" aria-hidden />
                  </LinkButton>
                  <LinkButton href={`/attendance/${batch.id}/report`} variant="secondary">
                    Monthly
                  </LinkButton>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {total > rows.length && (
        <p className="mt-4 text-sm text-muted" data-testid="att-more">
          Showing {rows.length} of {total} batches. Search to find the others.
        </p>
      )}
      <p className="mt-6 text-xs text-muted">
        Late, leave and medical count as attended; only absent counts against a student. Cancelled classes never count. <Link className="underline" href="/timetable">See the timetable</Link>.
      </p>
    </>
  );
}
