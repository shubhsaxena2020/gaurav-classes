import type { Metadata } from "next";
import { Clock, DoorOpen, UserRound, X } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { removeSlotAction } from "@/actions/attendance";
import { listBatches } from "@/server/academic";
import { narrow } from "@/server/scope";
import { formatHm, listSlots, WEEKDAYS } from "@/server/timetable";
import { AddSlotForm } from "@/components/timetable-forms";
import { Button, Card, EmptyState, PageHeader, Select } from "@/components/ui";

export const metadata: Metadata = { title: "Timetable" };
export const dynamic = "force-dynamic";

export default async function TimetablePage({ searchParams }: { searchParams: Promise<{ batch?: string }> }) {
  const user = await requirePath("/timetable");
  const scope = narrow(scopeOf(user), await selectedBranchId());
  const db = await getDb();
  const manage = can(user.role, "timetable.manage");
  const batchFilter = (await searchParams).batch || undefined;
  const [slots, batches] = await Promise.all([listSlots(db, scope, { batchId: batchFilter && /^[0-9a-f-]{36}$/i.test(batchFilter) ? batchFilter : undefined }), manage ? listBatches(db, scope, { includeInactive: false }) : Promise.resolve([])]);
  const days = WEEKDAYS.map((name, i) => ({ name, slots: slots.filter((s) => s.weekday === i + 1) })).filter((d, i) => d.slots.length || i < 6);
  return (
    <>
      <PageHeader title="Timetable" subtitle="Weekly classes. Adding a class is refused when the batch, the teacher or the room is already busy at that time." />
      {manage && batches.length > 0 && <AddSlotForm batches={batches.map((b) => ({ id: b.id, label: `${b.name} (${b.branchName})`, teachers: b.teachers }))} />}
      {manage && (
        <form method="get" className="mb-4 flex items-center gap-2">
          <label htmlFor="tt-batch" className="sr-only">
            Show batch
          </label>
          <Select id="tt-batch" name="batch" defaultValue={batchFilter ?? ""} className="max-w-xs">
            <option value="">All batches</option>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} ({b.branchName})
              </option>
            ))}
          </Select>
          <Button type="submit" variant="secondary">
            Filter
          </Button>
        </form>
      )}
      {!slots.length ? (
        <EmptyState title="No classes scheduled" body={manage ? "Add the first weekly class above." : "Nothing is scheduled for your batches yet."} />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="week">
          {days.map((d) => (
            <Card key={d.name} className="p-4">
              <h2 className="mb-2 text-sm font-extrabold uppercase tracking-wide text-brand">{d.name}</h2>
              {!d.slots.length ? (
                <p className="text-sm text-muted">No classes</p>
              ) : (
                <ul className="space-y-2">
                  {d.slots.map((s) => (
                    <li key={s.id} className="rounded-xl border border-line bg-background/60 p-3">
                      <div className="flex items-start justify-between gap-2">
                        <p className="tabular flex items-center gap-1.5 text-sm font-bold">
                          <Clock className="size-3.5 text-muted" aria-hidden /> {formatHm(s.startMin)} - {formatHm(s.endMin)}
                        </p>
                        {manage && (
                          <form action={removeSlotAction}>
                            <input type="hidden" name="id" value={s.id} />
                            <button className="grid size-6 place-items-center rounded-md text-muted hover:bg-bad-tint hover:text-bad" aria-label={`Remove ${s.batchName} ${formatHm(s.startMin)}`}>
                              <X className="size-4" aria-hidden />
                            </button>
                          </form>
                        )}
                      </div>
                      <p className="mt-0.5 text-sm font-semibold">
                        {s.batchName}
                        {s.subject ? <span className="font-normal text-muted"> &middot; {s.subject}</span> : null}
                      </p>
                      <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted">
                        {s.teacherName && (
                          <span className="inline-flex items-center gap-1">
                            <UserRound className="size-3.5" aria-hidden /> {s.teacherName}
                          </span>
                        )}
                        {s.room && (
                          <span className="inline-flex items-center gap-1">
                            <DoorOpen className="size-3.5" aria-hidden /> {s.room}
                          </span>
                        )}
                        {scope.all && <span>{s.branchName}</span>}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
