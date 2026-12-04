import type { Metadata } from "next";
import { LinkButton, PageHeader } from "@/components/ui";
import { ChildSwitcher } from "@/components/child-switcher";
import { MonthCalendar } from "@/components/r3-views";
import { todayIST } from "@/lib/money";
import { requireViewer } from "@/lib/viewer";
import { familyCalendar, isMonth, staffMonthEvents, type CalEvent } from "@/server/calendar";

export const metadata: Metadata = { title: "Calendar" };
export const dynamic = "force-dynamic";

/** One month of classes, tests, holidays, notice deadlines and homework due dates. A student or parent sees their own; staff see their branches (a teacher: their own batches). */
export default async function CalendarPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const sp = await searchParams;
  const today = todayIST();
  const month = isMonth(sp.month) ? sp.month : today.slice(0, 7);
  const { user, db, family, scope } = await requireViewer("/calendar");
  let events: CalEvent[] = [];
  if (family) {
    if (family.ctx) events = await familyCalendar(db, family.ctx, user.role as "student" | "parent", month);
  } else if (scope) {
    events = await staffMonthEvents(db, scope, month);
  }
  return (
    <>
      {family && <ChildSwitcher kids={family.kids} selectedId={family.ctx?.studentId ?? null} label="Child" />}
      <PageHeader title="Calendar" subtitle={family ? "Your classes, tests, holidays, homework and notice deadlines." : "Classes, tests, holidays and homework across your branches."} actions={<div className="flex flex-wrap gap-2"><LinkButton href={`/api/calendar/ics?month=${month}`} variant="secondary" size="sm" prefetch={false} data-testid="ics-link">Add to my calendar (.ics)</LinkButton><LinkButton href="/calendar/week" variant="secondary" size="sm">Week timetable</LinkButton></div>} />
      <MonthCalendar month={month} today={today} events={events} />
    </>
  );
}
