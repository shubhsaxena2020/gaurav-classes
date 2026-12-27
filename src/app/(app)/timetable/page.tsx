import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { ChevronLeft, ChevronRight, Clock, DoorOpen, UserRound, X } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { addDays, formatDate, isRealDate, todayIST } from "@/lib/money";
import { can } from "@/lib/permissions";
import { inLiveWindow } from "@/lib/dashboard-math";
import { cn } from "@/lib/utils";
import { removeSlotAction } from "@/actions/attendance";
import { listBatches } from "@/server/academic";
import { CLOSURE_KINDS, closureRange, listClosures } from "@/server/closures";
import { listExceptions, listOccurrences, type OccurrenceRow } from "@/server/occurrences";
import { loadTeachers } from "@/server/teachers";
import { formatHm, listSlots, WEEKDAYS } from "@/server/timetable";
import { AddSlotForm } from "@/components/timetable-forms";
import { ClassActions, ExtraClassForm, RevertButton } from "@/components/schedule-forms";
import { ActionForm, Badge, Button, Card, EmptyState, Input, LinkButton, PageHeader, Select } from "@/components/ui";

export const metadata: Metadata = { title: "Timetable" };
export const dynamic = "force-dynamic";

const KIND_LABEL = { cancel: "Cancelled", reschedule: "Moved", extra: "Extra class", substitute: "Substitute teacher", room_change: "Room change" } as const;
const BADGE_TONE = { cancelled: "bad", moved_away: "warn", moved: "brand", extra: "brand", substitute: "warn", room: "warn" } as const;

export default async function TimetablePage({ searchParams }: { searchParams: Promise<{ batch?: string; date?: string }> }) {
  const user = await requirePath("/timetable");
  const scope = scopeOf(user);
  const db = await getDb();
  const manage = can(user.role, "timetable.manage");
  const change = can(user.role, "timetable.change");
  const isAdmin = user.role === "super_admin" || user.role === "branch_admin";
  const sp = await searchParams;
  const batchFilter = sp.batch && /^[0-9a-f-]{36}$/i.test(sp.batch) ? sp.batch : undefined;
  const today = todayIST();
  const date = sp.date && isRealDate(sp.date) ? sp.date : today;
  const [slots, batches, dayClasses, changes, closures] = await Promise.all([
    listSlots(db, scope, { batchId: batchFilter }),
    manage || change ? listBatches(db, scope, { includeInactive: false }) : Promise.resolve([]),
    listOccurrences(db, scope, { from: date, to: date, batchId: batchFilter, limit: 200 }),
    change ? listExceptions(db, scope, { limit: 15, sinceDays: 30 }) : Promise.resolve([]),
    listClosures(db, scope, { limit: 8 }),
  ]);
  // Teachers who could cover a class: those attached to the class's branch (admins only).
  const teachers = isAdmin ? await loadTeachers(db, scope, [...new Set(dayClasses.map((c) => c.branchId))]) : [];
  const pickable = user.role === "teacher" ? batches.filter((b) => b.teachers.some((t) => t.id === user.id)) : batches;
  const days = WEEKDAYS.map((name, i) => ({ name, slots: slots.filter((s) => s.weekday === i + 1) })).filter((d, i) => d.slots.length || i < 6);
  const q = (d: string) => `/timetable?date=${d}${batchFilter ? `&batch=${batchFilter}` : ""}`;
  return (
    <>
      <PageHeader
        title="Timetable"
        subtitle="Choose a date and batch to see the day’s classes."
        actions={
          can(user.role, "schedule.bulk") ? (
            <>
              <LinkButton href="/timetable/closures" variant="secondary">
                Closures and holidays
              </LinkButton>
              <LinkButton href="/timetable/bulk" variant="secondary">
                Bulk changes
              </LinkButton>
            </>
          ) : undefined
        }
      />

      {closures.some((c) => c.status === "published") && (
        <section aria-label="Closures" className="mb-6" data-testid="closure-calendar">
          <h2 className="mb-2 text-base font-bold">Holidays and closures</h2>
          <ul className="space-y-1 text-sm">
            {closures
              .filter((c) => c.status === "published")
              .map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-x-2">
                  <Badge tone="warn">{CLOSURE_KINDS[c.kind]}</Badge>
                  <span className="font-semibold">{c.title}</span>
                  <span className="text-muted">
                    {closureRange(c)}
                  </span>
                </li>
              ))}
          </ul>
        </section>
      )}

      <section aria-label="Classes on a day" className="mb-8">
        <div className="mb-3 flex flex-wrap items-start gap-2">
          <Link href={q(addDays(date, -1))} prefetch={false} aria-label="Previous day" className="grid size-10 place-items-center rounded-lg border border-line bg-surface hover:bg-background">
            <ChevronLeft className="size-4" aria-hidden />
          </Link>
          <form method="get" className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-end gap-2 md:flex md:flex-initial">
            <label htmlFor="tt-date" className="sr-only">
              Day
            </label>
            <Input id="tt-date" type="date" name="date" defaultValue={date} className="min-w-0 md:w-44" />
            {(manage || change) && (
              <>
                <label htmlFor="tt-batch" className="sr-only">
                  Show batch
                </label>
                <Select id="tt-batch" name="batch" defaultValue={batchFilter ?? ""} className="col-span-2 row-start-2 min-w-0 md:w-72">
                  <option value="">All batches</option>
                  {pickable.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              </>
            )}
            <Button type="submit" variant="secondary">
              Show
            </Button>
          </form>
          <Link href={q(addDays(date, 1))} prefetch={false} aria-label="Next day" className="grid size-10 place-items-center rounded-lg border border-line bg-surface hover:bg-background">
            <ChevronRight className="size-4" aria-hidden />
          </Link>
          {date !== today && (
            <LinkButton href={q(today)} variant="ghost">
              Today
            </LinkButton>
          )}
        </div>
        <h2 className="mb-2 text-base font-bold">
          {date === today ? "Today" : WEEKDAYS[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7]}, {formatDate(date)}
        </h2>
        {!dayClasses.length ? (
          <EmptyState title="No classes on this day" body="Nothing is scheduled for the batches you can see." />
        ) : (
          <ul className="divide-y divide-line rounded-2xl border border-line bg-surface" data-testid="day-classes">
            {dayClasses.map((c) => (
              <ClassRow key={c.id} c={c} canChange={change && date >= today && (c.status === "scheduled" || c.status === "extra")} canSubstitute={isAdmin} today={today} teachers={teachers.filter((t) => t.branchIds.includes(c.branchId)).map((t) => ({ id: t.id, name: t.name }))} />
            ))}
            {dayClasses.length >= 200 && <li className="text-xs text-muted">Showing the first 200 classes. Pick a batch to narrow it down.</li>}
          </ul>
        )}
      </section>

      {change && pickable.length > 0 && (
        <Card className="mb-8 p-5">
          <h2 className="mb-3 text-base font-bold">Add an extra class</h2>
          <ExtraClassForm today={today} batches={pickable.map((b) => ({ id: b.id, label: `${b.name}`, teachers: b.teachers }))} />
        </Card>
      )}

      {change && (
        <section aria-label="Recent changes" className="mb-10">
          <h2 className="mb-2 text-base font-bold">Recent changes</h2>
          {!changes.length ? (
            <p className="text-sm text-muted">No changes in the last 30 days.</p>
          ) : (
            <Card className="divide-y divide-line overflow-hidden" data-testid="changes">
              {changes.map((e) => (
                <div key={e.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="text-sm font-bold">
                      {KIND_LABEL[e.kind]} &middot; {e.batchName}
                    </p>
                    <p className="text-xs text-muted">
                      {formatDate(e.date)} {formatHm(e.startMin)} &middot; by {e.createdByName || "staff"}
                      {e.reasonLabel ? ` · ${e.reasonLabel}` : ""}
                      {e.note ? ` · ${e.note}` : ""}
                    </p>
                  </div>
                  {e.status === "reverted" ? <Badge>Undone{e.revertedByName ? ` by ${e.revertedByName}` : ""}</Badge> : e.revertable ? <RevertButton id={e.id} /> : <span className="text-xs text-muted">Undo a later change first</span>}
                </div>
              ))}
            </Card>
          )}
        </section>
      )}

      <h2 className="mb-1 text-lg font-extrabold tracking-tight">Weekly timetable</h2>
      <p className="mb-4 text-sm text-muted">Classes repeat each week. Choose a free time for the batch, teacher and room.</p>
      {manage && batches.length > 0 && <AddSlotForm batches={batches.map((b) => ({ id: b.id, label: `${b.name}`, teachers: b.teachers }))} />}
      {!slots.length ? (
        <EmptyState title="No classes scheduled" body={manage ? "Add the first weekly class above." : "Nothing is scheduled for your batches yet."} />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="week">
          {days.map((d) => (
            <Card key={d.name} className="p-4">
              <h3 className="mb-2 text-sm font-extrabold uppercase tracking-wide text-brand">{d.name}</h3>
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
                          <ActionForm action={removeSlotAction} success="Weekly class removed" confirm={{ title: "Remove this weekly class?", body: "Future classes from it are removed too." }}>
                            <input type="hidden" name="id" value={s.id} />
                            <button className="grid size-6 place-items-center rounded-md text-muted hover:bg-bad-tint hover:text-bad" aria-label={`Remove ${s.batchName} ${formatHm(s.startMin)}`}>
                              <X className="size-4" aria-hidden />
                            </button>
                          </ActionForm>
                        )}
                      </div>
                      <p className="mt-0.5 text-sm font-semibold">
                        {s.batchName}
                        {s.subject ? <span className="font-normal text-muted"> &middot; {s.subject}</span> : null}
                      </p>
                      <p className="col-start-1 flex flex-wrap gap-x-3 text-xs text-muted lg:col-start-2 lg:row-start-2">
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

function ClassRow({ c, canChange, canSubstitute, today, teachers }: { c: OccurrenceRow; canChange: boolean; canSubstitute: boolean; today: string; teachers: { id: string; name: string }[] }) {
  return (
    <li className={cn("grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-3 lg:grid-cols-[10rem_minmax(0,1fr)_auto_auto]", !c.live && "bg-background/60")} data-status={c.status}>
      <div className="col-start-1 flex flex-wrap items-center gap-x-3 gap-y-1 lg:row-span-2">
        <p className={cn("tabular flex items-center gap-1.5 text-sm font-bold", !c.live && "text-muted line-through")}>
          <Clock className="size-3.5 text-muted" aria-hidden /> {formatHm(c.startMin)} - {formatHm(c.endMin)}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {c.badges.map((b, i) => (
            <Badge key={i} tone={BADGE_TONE[b.kind]}>
              {b.text}
            </Badge>
          ))}
        </div>
      </div>
      <p className={cn("col-start-1 wrap-anywhere text-sm font-bold lg:col-start-2 lg:row-start-1", !c.live && "text-muted line-through")}>
        {c.batchName}
        {c.subject ? <span className="font-normal text-muted"> &middot; {c.subject}</span> : null}
      </p>
      <p className="col-start-1 flex flex-wrap gap-x-3 text-xs text-muted lg:col-start-2 lg:row-start-2">
        {c.teacherName && (
          <span className="inline-flex items-center gap-1">
            <UserRound className="size-3.5" aria-hidden /> {c.teacherName}
          </span>
        )}
        {c.room && (
          <span className="inline-flex items-center gap-1">
            <DoorOpen className="size-3.5" aria-hidden /> {c.room}
          </span>
        )}
      </p>
      {c.date === today && c.live && c.status !== "completed" && inLiveWindow(c) && <LinkButton className="col-span-2 w-fit lg:col-span-1 lg:col-start-3 lg:row-span-2 lg:row-start-1" size="sm" href={`/classes?slot=${c.id}`}>Start live class</LinkButton>}
      {canChange && <ClassActions canSubstitute={canSubstitute} c={{ id: c.id, date: c.date, today, startHm: formatHm(c.startMin), endHm: formatHm(c.endMin), room: c.room, teacherId: c.teacherId, teachers }} />}
    </li>
  );
}
