import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { addDays, formatDate, todayIST, isRealDate } from "@/lib/money";
import { AuthzError } from "@/lib/errors";
import { isUuid } from "@/server/access";
import { formatHm } from "@/server/timetable";
import { getSheet, TEACHER_EDIT_DAYS } from "@/server/attendance";
import { AttendanceSheet } from "@/components/attendance-sheet";
import { Button, EmptyState, Input, LinkButton } from "@/components/ui";

export const metadata: Metadata = { title: "Mark attendance" };
export const dynamic = "force-dynamic";

export default async function MarkPage({ params, searchParams }: { params: Promise<{ batchId: string }>; searchParams: Promise<{ date?: string; class?: string }> }) {
  const user = await requirePath("/attendance");
  const { batchId } = await params;
  const today = todayIST();
  const sp = await searchParams;
  const q = sp.date;
  const date = q && isRealDate(q) && q <= today ? q : today;
  let sheet;
  try {
    sheet = await getSheet(await getDb(), scopeOf(user), batchId, date, sp.class && isUuid(sp.class) ? sp.class : null);
  } catch (e) {
    if (e instanceof AuthzError) notFound();
    throw e;
  }
  const min = user.role === "teacher" ? addDays(today, -TEACHER_EDIT_DAYS) : undefined;
  return (
    <>
      <Link href="/attendance" className="mb-3 inline-flex items-center gap-1 text-sm font-semibold text-muted hover:text-brand">
        <ArrowLeft className="size-4" aria-hidden /> All batches
      </Link>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-extrabold tracking-tight sm:text-2xl">{sheet.batch.name}</h1>
          <p className="text-sm text-muted">
            {sheet.batch.branchName} &middot; {date === today ? "Today" : formatDate(date)}
            {sheet.saved && sheet.markedByName ? ` · saved by ${sheet.markedByName}` : ""}
          </p>
        </div>
        <form method="get" className="flex items-center gap-2">
          <label className="sr-only" htmlFor="att-date">
            Date
          </label>
          <Input id="att-date" type="date" name="date" defaultValue={date} max={today} min={min} className="w-40" />
          <Button type="submit" variant="secondary">
            Go
          </Button>
          <LinkButton href={`/attendance/${sheet.batch.id}/report`} variant="ghost">
            Monthly
          </LinkButton>
        </form>
      </div>
      {sheet.classes.length > 1 && (
        <nav aria-label="Classes on this day" className="mb-4 flex flex-wrap gap-2" data-testid="day-classes">
          {sheet.classes.map((c) => (
            <Link
              key={c.id}
              href={`/attendance/${sheet.batch.id}?date=${date}&class=${c.id}`}
              aria-current={c.id === sheet.occurrenceId ? "page" : undefined}
              className={`rounded-full border px-3 py-1.5 text-xs font-bold ${c.id === sheet.occurrenceId ? "border-brand bg-brand-tint text-brand" : "border-line text-muted"} ${c.live ? "" : "line-through"}`}
            >
              {formatHm(c.startMin)}-{formatHm(c.endMin)}
              {c.subject ? ` ${c.subject}` : ""}
              {c.status === "cancelled" ? " (cancelled)" : c.status === "rescheduled" ? " (moved)" : c.marked ? " (marked)" : ""}
            </Link>
          ))}
        </nav>
      )}
      {!sheet.counts && !sheet.blocked && <p className="mb-3 rounded-lg bg-warn-tint px-3 py-2 text-sm font-semibold text-warn">This extra class does not count toward the attendance percentage. The sheet is still kept.</p>}
      {sheet.blocked ? (
        <EmptyState title="No attendance sheet for this day" body={sheet.blocked} action={<LinkButton href="/timetable" variant="secondary">See the timetable</LinkButton>} />
      ) : !sheet.rows.length ? (
        <EmptyState title="No active students on this date" body="Students appear here from the day they joined the batch." />
      ) : (
        <AttendanceSheet key={`${sheet.batch.id}-${date}-${sheet.occurrenceId}`} batchId={sheet.batch.id} date={date} rows={sheet.rows} saved={sheet.saved} occurrenceId={sheet.occurrenceId} />
      )}
    </>
  );
}
