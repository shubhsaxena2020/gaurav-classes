"use client";

import { useEffect, useRef, useState } from "react";
import Form from "next/form";
import { ChevronDown, ChevronLeft, ChevronRight, Printer } from "lucide-react";
import { ClassActions, ExtraClassForm } from "@/components/schedule-forms";
import { Popover } from "@/components/shell/popover";
import { Badge, Button, Field, Input, LinkButton, Select, buttonClass } from "@/components/ui";
import Link from "@/components/ui/link";
import { Dialog } from "@/components/ui/dialog";
import { inLiveWindow, nowMinIST } from "@/lib/dashboard-math";
import { addDays, formatDate, todayIST } from "@/lib/money";
import { can, type Role } from "@/lib/permissions";
import { groupWeek, ordinal } from "@/lib/timetable-week";
import { cn } from "@/lib/utils";
import type { OccurrenceRow } from "@/server/occurrences";
import type { weekClosures } from "@/server/calendar";

type Time = { startMin: number; endMin: number };
type Props = {
  monday: string; today: string; minute: number; rows: OccurrenceRow[]; role: Role; learner?: string;
  filters: { date: string; batch: string; teacher: string; room: string };
  batches: React.ComponentProps<typeof ExtraClassForm>["batches"];
  teachers: [string, string][]; rooms: string[]; cover: { id: string; name: string; branchIds: string[] }[];
  holidays: Awaited<ReturnType<typeof weekClosures>>; liveRooms: Record<string, string>;
};
const hm = (m: number) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
const span = (t: Time) => hm(t.startMin) + "–" + hm(t.endMin);
const dayName = (date: string) => new Intl.DateTimeFormat("en-IN", { weekday: "long", timeZone: "UTC" }).format(new Date(date));
const tones = { cancelled: "bad", moved_away: "warn", moved: "brand", extra: "brand", substitute: "warn", room: "warn" } as const;

export function WeekGrid({ monday, today, minute, rows, role, learner, filters, batches, teachers, rooms, cover, holidays, liveRooms }: Props) {
  const [clock, setClock] = useState({ today, minute });
  const sheet = useRef<HTMLElement>(null);
  const [edit, setEdit] = useState<OccurrenceRow | null>(null);
  const [showDay, setShowDay] = useState(false);
  const [add, setAdd] = useState<(Time & { date: string }) | null>(null);
  const staff = can(role, "timetable.change");
  const admin = can(role, "timetable.manage");
  const { days, periods } = groupWeek(monday, rows);
  const go = (date: string) => "/timetable?" + new URLSearchParams({ ...filters, date });
  const current = clock.today >= monday && clock.today <= addDays(monday, 6);
  const daily = rows.filter(c => c.date === clock.today);
  const selected = rows.filter(c => c.date === filters.date);
  const next = daily.findIndex(c => c.live && c.endMin > clock.minute);
  const first = next < 0 ? Math.max(0, daily.length - 3) : Math.min(next, Math.max(0, daily.length - 3));
  const selection = [learner, batches.find(b => b.id === filters.batch)?.label, teachers.find(([id]) => id === filters.teacher)?.[1], filters.room].filter(Boolean).join(" · ");
  useEffect(() => {
    const timer = setInterval(() => setClock({ today: todayIST(), minute: nowMinIST() }), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const page = sheet.current!;
    function fit() {
      page.dataset.print = "";
      // Measure with print typography at the A4 content width, including stacked classes.
      page.style.zoom = String(Math.min(1, (191 * 96 / 25.4) / page.scrollHeight));
    }
    function reset() {
      delete page.dataset.print;
      page.style.zoom = "";
    }
    window.addEventListener("beforeprint", fit);
    window.addEventListener("afterprint", reset);
    return () => {
      window.removeEventListener("beforeprint", fit);
      window.removeEventListener("afterprint", reset);
    };
  }, []);

  function lesson(c: OccurrenceRow, period?: Time) {
    const active = c.live && c.status !== "completed" && c.date === clock.today;
    const now = active && clock.minute >= c.startMin && clock.minute < c.endMin;
    const change = staff && c.date >= clock.today && c.live && c.status !== "completed";
    const showTime = !period || c.startMin !== period.startMin || c.endMin !== period.endMin;
    const info = !period ? <>
      <span className="tabular font-bold text-brand">{span(c)} {now && <Badge tone="ok">Now</Badge>}</span>
      <span className="min-w-0 flex-1">
        <b className={cn("block", !c.live && "line-through")}>{c.subject || c.batchName}</b>
        <span className="block text-xs text-muted">{[c.teacherName, c.room, staff && c.subject && c.batchName].filter(Boolean).join(" · ")}</span>
        {c.badges.map(b => <Badge key={b.kind} tone={tones[b.kind]}>{b.text}</Badge>)}
      </span>
    </> : <>
      {now && <Badge tone="ok">Now</Badge>}
      {c.badges.map(b => <Badge key={b.kind} tone={tones[b.kind]} className="max-w-full wrap-anywhere">{b.text}</Badge>)}
      {showTime && <span className="tabular font-bold text-brand">{span(c)}</span>}
      {c.teacherName && <span>{c.teacherName}</span>}
      <span className={cn("font-bold", !c.live && "line-through")}>{c.subject || c.batchName}</span>
      {c.room && <span className="text-muted">{c.room}</span>}
      {staff && c.subject && <span className="text-xs text-muted">{c.batchName}</span>}
    </>;
    const cls = period ? "flex w-full flex-col items-center gap-0.5 p-1.5 text-center wrap-anywhere" : "flex w-full items-start gap-3 py-2 text-left wrap-anywhere";
    return <div key={c.id} data-status={c.status} data-testid={period ? (c.live ? "week-class" : "week-class-off") : undefined} className={cn("lesson", !c.live && "text-muted", now && "bg-ok-tint")}>
      {change ? <button onClick={() => setEdit(c)} className={cn(cls, "hover:bg-brand-tint hover:text-brand")}>
        <span className="sr-only">Change {dayName(c.date)}{!showTime && ` ${span(c)}`}: </span>
        {info}
      </button> : <div className={cls}>{info}</div>}
      {c.live && <div className="no-print flex flex-wrap justify-center gap-x-3 text-xs font-bold text-brand [&_a]:inline-flex [&_a]:min-h-7 [&_a]:items-start [&_a]:hover:underline">
        {staff && c.date <= clock.today && <Link href={`/attendance/${c.batchId}?date=${c.date}&class=${c.id}`}>Attendance</Link>}
        {liveRooms[c.id] ? <Link href={"/classes/" + liveRooms[c.id]}>Join live class</Link> :
          active && inLiveWindow(c, clock.minute) && can(role, "live.join") && <Link href={staff ? "/classes?slot=" + c.id : "/classes"}>{staff ? "Start live class" : "Live classes"}</Link>}
      </div>}
    </div>;
  }

  return <section ref={sheet} data-testid="week-grid" className="week">
    <div className="mb-4 flex items-center justify-between gap-2">
      <h1 className="t-page">My TimeTable</h1>
      <div className="no-print flex gap-2">
        <Button variant="secondary" className="px-3" aria-label="Print" onClick={() => window.print()}><Printer className="size-4" aria-hidden /><span className="hidden sm:inline">Print</span></Button>
        <Popover label="More timetable options" trigger={({ props }) => <button className={buttonClass("secondary", "md", "px-3")} {...props}>More <ChevronDown className="size-4" aria-hidden /></button>}>
          {close => <div className="grid w-56 p-1.5 text-sm font-semibold [&_a]:rounded-lg [&_a]:px-3 [&_a]:py-3 [&_a]:hover:bg-surface-2" onClick={close}>
            <button className="rounded-lg px-3 py-3 text-left hover:bg-surface-2" onClick={() => setShowDay(true)}>Classes on {formatDate(filters.date)}</button>
            {staff && batches.length > 0 && <Link href={go(filters.date) + "&more=extra"}>Add an extra class</Link>}
            {admin && <Link href={go(filters.date) + "&more=weekly"}>Weekly classes</Link>}
            {admin && <Link href="/timetable/bulk">Bulk changes</Link>}
            {admin && <Link href="/timetable/closures">Closures and holidays</Link>}
            {staff && <Link href={go(filters.date) + "&more=changes"}>Recent changes &amp; undo</Link>}
            <Link href="/calendar">Month calendar</Link>
          </div>}
        </Popover>
      </div>
    </div>
    <Form action="/timetable" prefetch={false} className="no-print mb-3 grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2 sm:flex sm:flex-wrap">
      <Field label="Change date" className="min-w-0 sm:w-44"><Input type="date" name="date" required defaultValue={filters.date} /></Field>
      {staff && <div className="col-span-2 row-start-2 grid min-w-0 grid-cols-3 gap-2 sm:flex-1 sm:basis-80">
        <Field label="Batch" className="min-w-0"><Select name="batch" defaultValue={filters.batch}>
          <option value="">All</option>{batches.map(b => <option key={b.id} value={b.id}>{b.label}</option>)}
        </Select></Field>
        <Field label="Teacher" className="min-w-0"><Select name="teacher" defaultValue={filters.teacher}>
          <option value="">All</option>{teachers.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </Select></Field>
        <Field label="Room" className="min-w-0"><Select name="room" defaultValue={filters.room}>
          <option value="">All</option>{rooms.map(r => <option key={r}>{r}</option>)}
        </Select></Field>
      </div>}
      <Button type="submit">Show</Button>
    </Form>
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <nav aria-label="Week" className="no-print flex w-full justify-between gap-1 sm:w-auto">
        <LinkButton variant="secondary" className="px-2 max-sm:text-xs" href={go(addDays(filters.date, -7))}><ChevronLeft className="size-4" aria-hidden />Previous week</LinkButton>
        <LinkButton variant="ghost" className="px-2 text-brand max-sm:text-xs" href={go(clock.today)}>This week</LinkButton>
        <LinkButton variant="secondary" className="px-2 max-sm:text-xs" href={go(addDays(filters.date, 7))}>Next week<ChevronRight className="size-4" aria-hidden /></LinkButton>
      </nav>
      <h2 className="text-sm font-bold">{formatDate(monday)} – {formatDate(addDays(monday, 6))}{selection && <span className="block text-xs font-medium text-muted sm:text-right">{selection}</span>}</h2>
    </div>
    {current && <section className="no-print mb-3 rounded-xl border border-line bg-surface p-3 text-sm md:hidden" aria-label="Today">
      <h2 className="font-bold text-brand">Today · {dayName(clock.today)}</h2>
      {daily.length ? <div className="divide-y divide-line">
        {first > 0 && <details><summary className="cursor-pointer py-2 font-bold text-brand">Earlier today ({first})</summary>{daily.slice(0, first).map(c => lesson(c))}</details>}
        {daily.slice(first, first + 3).map(c => lesson(c))}
        {daily.length > first + 3 && <details><summary className="cursor-pointer py-2 font-bold text-brand">Later today ({daily.length - first - 3})</summary>{daily.slice(first + 3).map(c => lesson(c))}</details>}
      </div> : <p className="mt-1 text-muted">No classes today.</p>}
    </section>}
    {!periods.length && <p className="mb-3 text-sm text-muted">No classes this week.{staff && " Try another filter or add a class from More."}</p>}
    {staff && periods.length > 0 && <p className="no-print mb-2 text-xs text-muted">Select an upcoming class to change it, or a free slot to add one.</p>}
    {periods.length > 2 && <p className="no-print mb-2 text-xs text-muted sm:hidden">Swipe across to see later lectures.</p>}
    <div className="week-frame overflow-x-auto rounded-xl border border-line bg-surface" role="region" aria-label="Weekly timetable" tabIndex={0}>
      <table data-testid="week" className="w-full table-fixed border-separate border-spacing-0 text-center text-sm" style={{ minWidth: 104 + Math.max(1, periods.length) * 108 }}>
        <thead><tr className="bg-surface-2">
          <th scope="col">Day</th>
          {periods.map((p, i) => <th scope="col" key={i}>{ordinal(i + 1)} lecture<span className="tabular mt-1 block text-xs font-medium text-muted">{span(p)}</span></th>)}
          {!periods.length && <th scope="col">Classes</th>}
        </tr></thead>
        {days.map(day => {
          const isToday = day === clock.today;
          const closed = holidays.filter(h => h.from <= day && h.to >= day);
          const count = periods.length || 1;
          return <tbody key={day} data-date={day} className={isToday ? "bg-brand-tint" : "bg-surface"} data-testid={isToday ? "week-today" : undefined}>
            <tr>
              <th scope="rowgroup" rowSpan={closed.length ? 2 : 1} className={cn("text-left", isToday && "text-brand")}>
                {dayName(day)}<span className="mt-1 block text-xs font-medium">{isToday ? "Today" : formatDate(day).slice(0, 6)}</span>
              </th>
              {closed.length > 0 && <td colSpan={count} data-testid="closure-calendar" className="bg-warn-tint p-2 font-bold text-warn">{closed.map(h => [h.kind === "holiday" ? "Holiday" : "Closure", h.title, h.branch].filter(Boolean).join(" · ")).join(" / ")}</td>}
              {!closed.length && cells()}
            </tr>
            {closed.length > 0 && <tr>{cells()}</tr>}
          </tbody>;

          function cells() {
            if (!periods.length) return <td>–</td>;
            return periods.map((p, i) => {
              const list = p.lessons.filter(c => c.date === day);
              const free = batches.length > 0 && day >= clock.today && !closed.some(h => !h.branchId || filters.batch);
              return <td key={i} className="divide-y divide-line">
                {list.length ? list.map(c => lesson(c, p)) : free ?
                  <button className="h-full min-h-14 w-full text-muted hover:bg-brand-tint hover:text-brand" aria-label={`Add class on ${dayName(day)} ${span(p)}`} onClick={() => setAdd({ date: day, startMin: p.startMin, endMin: p.endMin })}>-</button> : <span className="text-muted">-</span>}
              </td>;
            });
          }
        })}
      </table>
    </div>
    <Dialog open={showDay} onClose={() => setShowDay(false)} title={dayName(filters.date) + ", " + formatDate(filters.date)}>
      <div className="divide-y divide-line text-sm" data-testid="day-classes">
        {selected.length ? selected.map(c => lesson(c)) : <p className="py-3 text-muted">No classes on this day.</p>}
      </div>
    </Dialog>
    <Dialog open={!!edit} onClose={() => setEdit(null)} title="Change class" className="w-[min(48rem,96vw)]" description={edit ? [edit.batchName, edit.subject, formatDate(edit.date), span(edit)].filter(Boolean).join(" · ") : ""}>
      {edit && <ClassActions canSubstitute={admin} c={{ ...edit, today: clock.today, startHm: hm(edit.startMin), endHm: hm(edit.endMin), teachers: cover.filter(t => t.branchIds.includes(edit.branchId)) }} />}
    </Dialog>
    <Dialog open={!!add} onClose={() => setAdd(null)} title="Add an extra class" className="w-[min(56rem,96vw)]">
      {add && <ExtraClassForm today={clock.today} batches={batches} initial={{ ...filters, date: add.date, start: hm(add.startMin), end: hm(add.endMin) }} />}
    </Dialog>
  </section>;
}
