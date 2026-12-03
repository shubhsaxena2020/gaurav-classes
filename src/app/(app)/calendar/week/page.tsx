import type { Metadata } from "next";
import { LinkButton, PageHeader } from "@/components/ui";
import { ChildSwitcher } from "@/components/child-switcher";
import { WeekGrid } from "@/components/r3-views";
import { isRealDate, todayIST } from "@/lib/money";
import { requireViewer } from "@/lib/viewer";
import { familyWeek, staffWeek, weekStart } from "@/server/calendar";
import { workableBatches, isUuid } from "@/server/access";
import type { OccurrenceRow } from "@/server/occurrences";

export const metadata: Metadata = { title: "Week timetable" };
export const dynamic = "force-dynamic";

/** The timetable as a week grid with a date picker (any week). Cancelled and moved classes stay in the grid, struck through with their reason. */
export default async function WeekPage({ searchParams }: { searchParams: Promise<{ date?: string; batch?: string }> }) {
  const sp = await searchParams;
  const today = todayIST();
  const monday = weekStart(sp.date && isRealDate(sp.date) ? sp.date : today);
  const { db, family, scope } = await requireViewer("/calendar");
  let rows: OccurrenceRow[] = [];
  let batchPick: { id: string; name: string }[] = [];
  let batchId: string | undefined;
  if (family) {
    if (family.ctx) rows = await familyWeek(db, family.ctx, monday);
  } else if (scope) {
    batchPick = (await workableBatches(db, scope)).map((b) => ({ id: b.id, name: `${b.name} (${b.branchName})` }));
    batchId = sp.batch && isUuid(sp.batch) && batchPick.some((b) => b.id === sp.batch) ? sp.batch : undefined;
    rows = await staffWeek(db, scope, monday, batchId);
  }
  return (
    <>
      {family && <ChildSwitcher kids={family.kids} selectedId={family.ctx?.studentId ?? null} label="Child" />}
      <PageHeader title="Week timetable" subtitle={family ? "Cancelled and moved classes are marked, not hidden." : "Every class of the week. Pick a batch to narrow it."} actions={<LinkButton href="/calendar" variant="secondary" size="sm">Month calendar</LinkButton>} />
      {batchPick.length > 1 && (
        <form method="get" className="mb-4 flex flex-wrap items-end gap-2">
          <input type="hidden" name="date" value={monday} />
          <label className="text-xs font-semibold text-muted">
            Batch
            <select name="batch" defaultValue={batchId ?? ""} className="mt-1 block h-10 rounded-lg border border-line bg-surface px-3 text-sm text-foreground">
              <option value="">All batches</option>
              {batchPick.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </label>
          <button type="submit" className="press h-10 rounded-lg border border-line bg-surface px-4 text-sm font-semibold hover:bg-surface-2">Show</button>
        </form>
      )}
      <WeekGrid monday={monday} today={today} rows={rows} extra={batchId ? `&batch=${batchId}` : ""} showTeacher />
    </>
  );
}
