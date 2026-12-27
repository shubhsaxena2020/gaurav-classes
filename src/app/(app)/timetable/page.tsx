import type { Metadata } from "next";
import { X } from "lucide-react";
import { scopeOf } from "@/lib/auth";
import { requireViewer } from "@/lib/viewer";
import { addDays, formatDate, isRealDate, todayIST } from "@/lib/money";
import { nowMinIST } from "@/lib/dashboard-math";
import { can } from "@/lib/permissions";
import { removeSlotAction } from "@/actions/attendance";
import { listBatches } from "@/server/academic";
import { familyWeek, staffWeek, weekClosures, weekStart } from "@/server/calendar";
import { listExceptions } from "@/server/occurrences";
import { listRooms } from "@/server/live-classes";
import { loadTeachers } from "@/server/teachers";
import { formatHm, listSlots, WEEKDAYS } from "@/server/timetable";
import { AddSlotForm } from "@/components/timetable-forms";
import { ChildSwitcher } from "@/components/child-switcher";
import { ExtraClassForm, RevertButton } from "@/components/schedule-forms";
import { ActionForm, Badge, Card, LinkButton } from "@/components/ui";
import { WeekGrid } from "./week-grid";
import "./week.css";

export const metadata: Metadata = { title: "Timetable" };
export const dynamic = "force-dynamic";

const KIND_LABEL = { cancel: "Cancelled", reschedule: "Moved", extra: "Extra class", substitute: "Substitute teacher", room_change: "Room change" } as const;

type Filters = { date?: string; batch?: string; teacher?: string; room?: string; more?: string };

export default async function TimetablePage({ searchParams }: { searchParams: Promise<Filters> }) {
  const { user, family, scope, db } = await requireViewer("/timetable");
  const manage = can(user.role, "timetable.manage");
  const sp = await searchParams;
  const today = todayIST();
  const date = typeof sp.date === "string" && isRealDate(sp.date) ? sp.date : today;
  const monday = weekStart(date);
  const panel = scope ? sp.more : undefined;
  const [week, available, holidays, liveRooms, slots, changes] = await Promise.all([
    scope ? staffWeek(db, scope, monday) : family?.ctx ? familyWeek(db, family.ctx, monday) : [],
    scope ? listBatches(db, scope, { includeInactive: false }) : [],
    weekClosures(db, monday, scope, family?.ctx?.branchId),
    can(user.role, "live.join") && monday <= today && today <= addDays(monday, 6) ? listRooms(db, scopeOf(user), true) : [],
    scope && manage && panel === "weekly" ? listSlots(db, scope) : [],
    scope && panel === "changes" ? listExceptions(db, scope, { limit: 15, sinceDays: 30 }) : [],
  ]);
  const batches = available.filter(b => user.role !== "teacher" || b.teachers.some(t => t.id === user.id));
  const choices = batches.map(b => ({ id: b.id, label: b.name, teachers: b.teachers }));
  const batch = batches.find(b => b.id === sp.batch);
  const teachers = new Map(batches.flatMap(b => b.teachers).map(t => [t.id, t.name]));
  for (const c of week) if (scope && c.teacherId) teachers.set(c.teacherId, c.teacherName);
  if (user.role === "teacher") teachers.set(user.id, user.name);
  const teacher = user.role === "teacher" && sp.teacher === undefined ? user.id : sp.teacher && teachers.has(sp.teacher) ? sp.teacher : "";
  const rooms = scope ? [...new Set(week.map(c => c.room).filter(Boolean))].sort() : [];
  const room = sp.room && rooms.includes(sp.room) ? sp.room : "";
  const rows = week.filter(c => (!batch || c.batchId === batch.id) && (!teacher || c.teacherId === teacher) && (!room || c.room === room));
  const cover = scope && manage ? await loadTeachers(db, scope, [...new Set(rows.map(c => c.branchId))]) : [];
  const filters = { date, batch: batch?.id ?? "", teacher, room };
  const back = "/timetable?" + new URLSearchParams(filters);
  return <>
    <div className="no-print">
      {family && <ChildSwitcher kids={family.kids} selectedId={family.ctx?.studentId ?? null} label="Child" />}
      {panel && <LinkButton href={back} variant="secondary" className="mb-4">Back to timetable</LinkButton>}
      {panel === "weekly" && manage && <>
        {choices.length > 0 && <AddSlotForm batches={choices} />}
        <h2 className="mb-2 font-bold">Repeating classes</h2>
        <Card className="mb-6 divide-y divide-line">
          {slots.map(s => <div key={s.id} className="flex items-center justify-between gap-3 p-3 text-sm">
            <span><b>{WEEKDAYS[s.weekday - 1]} {formatHm(s.startMin)}–{formatHm(s.endMin)}</b> · {[s.batchName, s.teacherName, s.subject, s.room].filter(Boolean).join(" · ")}</span>
            <ActionForm action={removeSlotAction} success="Weekly class removed" confirm={{ title: "Remove this weekly class?", body: "Future classes from it are removed too." }}>
              <input type="hidden" name="id" value={s.id} />
              <button className="grid size-10 place-items-center rounded-lg text-muted hover:bg-bad-tint hover:text-bad" aria-label={`Remove ${s.batchName} ${formatHm(s.startMin)}`}><X className="size-4" aria-hidden /></button>
            </ActionForm>
          </div>)}
          {!slots.length && <p className="p-4 text-sm text-muted">No repeating classes yet.</p>}
        </Card>
      </>}
      {panel === "extra" && choices.length > 0 && <Card className="mb-6 p-4">
        <h2 className="mb-3 font-bold">Add an extra class</h2>
        <ExtraClassForm batches={choices} today={today} initial={{ ...filters, date: date < today ? today : date, start: "16:00", end: "17:00" }} />
      </Card>}
      {panel === "changes" && (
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

    </div>
    <WeekGrid key={back} monday={monday} today={today} minute={nowMinIST()} rows={rows} role={user.role}
      filters={filters} batches={choices} teachers={[...teachers]} rooms={rooms} cover={cover}
      holidays={holidays.filter(h => !batch || !h.branchId || h.branchId === batch.branchId)}
      liveRooms={Object.fromEntries(liveRooms.filter(r => r.occurrenceId).map(r => [r.occurrenceId, r.id]))}
      learner={family?.ctx?.name} />
  </>;
}
