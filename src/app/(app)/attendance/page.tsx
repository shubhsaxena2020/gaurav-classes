import type { Metadata } from "next";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, ChevronRight } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { attendanceOverview, LOW_ATTENDANCE_PERCENT } from "@/server/attendance";
import { narrow } from "@/server/scope";
import { Badge, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Attendance" };
export const dynamic = "force-dynamic";

export default async function AttendancePage() {
  const user = await requirePath("/attendance");
  const rows = await attendanceOverview(await getDb(), narrow(scopeOf(user), await selectedBranchId()));
  return (
    <>
      <PageHeader title="Attendance" subtitle="Pick a batch and mark today's class. Everyone starts as present." />
      {!rows.length ? (
        <EmptyState title="No batches to mark" body={user.role === "teacher" ? "You are not assigned to any batch yet. Ask an admin to add you to a batch." : "Create a batch first."} />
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
      <p className="mt-6 text-xs text-muted">
        Late counts as attended. <Link className="underline" href="/timetable">See the timetable</Link>.
      </p>
    </>
  );
}
