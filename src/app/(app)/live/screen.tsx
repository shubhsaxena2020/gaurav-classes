"use client";

import { useEffect, useRef, useState } from "react";
import { Activity, BookOpen, CheckCheck, IndianRupee, Maximize2, Radio, ShoppingBag, UserPlus, UsersRound, Video } from "lucide-react";
import { Badge, Button, Card, LinkButton } from "@/components/ui";
import { activityText, recentEvents } from "@/components/live/activity";
import { Wall } from "./wall";
import { useLive } from "@/components/live/feed";
import { indiaTime } from "@/lib/live";
import { formatINR } from "@/lib/money";
import type { centreNow } from "@/server/live-dashboard";

const icons: Record<string, typeof Activity> = {
  class_started: Video, class_ended: Video, class_planned: BookOpen, class_cancelled: BookOpen, class_moved: BookOpen,
  attendance_saved: CheckCheck, viewer_joined: UsersRound, admission_requested: UserPlus, student_added: UserPlus,
  payment_recorded: IndianRupee, refund_recorded: IndianRupee, order_placed: ShoppingBag, bill_paid: IndianRupee, test_submitted: CheckCheck,
};

function NumberChange({ value, money = false }: { value: number; money?: boolean }) {
  const previous = useRef(value);
  const span = useRef<HTMLSpanElement>(null);
  const format = money ? formatINR : (n: number) => n.toLocaleString("en-IN");
  useEffect(() => {
    const from = previous.current;
    previous.current = value;
    if (from === value || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const start = performance.now();
    let raf: number;
    function frame(now: number) {
      const t = Math.min(1, (now - start) / 700);
      const n = Math.round(value + (from - value) * (1 - t) ** 3);
      if (span.current) span.current.textContent = money ? formatINR(n) : n.toLocaleString("en-IN");
      if (t < 1) raf = requestAnimationFrame(frame);
    }
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [value, money]);
  return <span ref={span}>{format(value)}</span>;
}

function Hourly({ hours }: { hours: number[] }) {
  const peak = Math.max(1, ...hours.map(Math.abs));
  return <div className="mt-2 flex h-8 items-end gap-[2px]" role="img" aria-label="Net collections by hour today, midnight to 11 pm IST">
    {hours.map((n, i) => <span key={i} title={i + ":00 IST · " + formatINR(n)}
      className={"flex-1 rounded-t-sm transition-[height] " + (n < 0 ? "bg-muted" : n ? "bg-brand" : "bg-line")}
      style={{ height: Math.max(9, Math.round(100 * Math.abs(n) / peak)) + "%" }} />)}
  </div>;
}

export type Data = Awaited<ReturnType<typeof centreNow>>;
export function LiveDashboard({ data, sample }: { data: Data; sample: boolean }) {
  const [wall, setWall] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const cursor = data.events[0]?.id ?? 0;
  const { offline, incoming } = useLive(cursor, true);
  const activity = recentEvents(data.events, incoming);
  useEffect(() => {
    // A browser leaving native fullscreen by itself must not expose the fee list.
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.fullscreenElement) setWall(false); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, []);
  const running = data.classes.filter(c => c.running).sort((a, b) => Number(b.online) - Number(a.online));
  const next = data.classes.filter(c => !c.running);
  const metrics = [["Net collections", data.net], ["Admission requests", data.admissions], ["Orders placed", data.orders], ["Live viewers", data.viewers]] as const;
  const exit = () => { if (document.fullscreenElement) void document.exitFullscreen(); setWall(false); };
  const numbers = metrics.map(([label, n], i) => <div className={wall ? "" : "relative bg-surface p-3 sm:p-5"} key={label}>
    <div className={wall ? "" : "text-sm font-semibold text-muted"}>{label}</div>
    <div className={wall ? "" : "mt-1 font-display text-2xl font-bold tracking-tight tabular-nums sm:text-4xl " + (i ? "" : "text-brand")}>
      <NumberChange value={n} money={!i} />
    </div>
    {!i && (wall ? <Hourly hours={data.hourly} /> : <div className="absolute right-5 bottom-5 hidden w-[30%] lg:block"><Hourly hours={data.hourly} /></div>)}
    {!wall && <div className="mt-1 hidden text-xs text-muted sm:block">{["Today by hour", "Received today", "Since midnight", "Students online"][i]}</div>}
  </div>);
  return <div ref={ref}>
    {wall ? <Wall data={data} activity={activity} sample={sample} offline={offline} exit={exit} numbers={numbers} /> : <>
    <div className="mb-4 flex items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="text-xl font-bold">{new Date(data.now).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Kolkata" })}</h1>
        <span className="text-sm text-muted">{indiaTime(new Date(data.now))} IST</span>
        <Badge tone={offline ? "warn" : "ok"}><Radio className="size-4" />{offline ? "Reconnecting" : "Live"}</Badge>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <LinkButton size="sm" variant="secondary" href="/classes">Live classes</LinkButton>
        <Button className="max-lg:hidden" variant="secondary" size="sm" onClick={() => { setWall(true); void ref.current?.requestFullscreen?.().catch(() => {}); }}><Maximize2 className="size-4" />Wall mode</Button>
      </div>
    </div>
    <Card className="mb-5 grid grid-cols-2 gap-px overflow-hidden bg-line lg:grid-cols-[1.3fr_1fr_1fr_1fr]">{numbers}</Card>
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(24rem,1fr)]">
      <div className="space-y-5">
        <section className="space-y-3">
          <h2 className="flex items-center gap-2 text-xl font-bold">Running now <Badge tone="brand">{running.length}</Badge></h2>
          {!running.length && <Card className="p-6 text-muted">No classes running right now.</Card>}
          {running.map(c => {
            const elapsed = Math.max(0, Math.floor((data.now - c.start) / 60000));
            const progress = Math.min(100, elapsed * 100 / c.duration);
            return <Card key={c.id} className="space-y-3 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-2 font-bold text-brand">{c.online && <Radio className="size-5" />}{c.location}</span>
                <span className="font-semibold tabular-nums text-muted">{elapsed} min {elapsed > c.duration ? "· overtime" : "of " + c.duration}</span>
              </div>
              <div><h3 className="font-bold wrap-anywhere text-xl sm:text-2xl">{c.title}</h3>
                <p className="mt-1 text-muted">{c.batch}</p></div>
              <div>
                <div role="progressbar" aria-label="Class progress" aria-valuenow={Math.round(progress)} className="h-2.5 rounded-full bg-surface-2">
                  <div className="h-full origin-left rounded-full bg-brand transition-[width] duration-700 motion-safe:animate-[gc-grow_650ms_ease-out]" style={{ width: progress + "%" }} />
                </div>
                <div className="mt-2 flex justify-between font-semibold tabular-nums text-muted"><span>{indiaTime(new Date(c.start))}</span><span>{indiaTime(new Date(c.start + c.duration * 60000))}</span></div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 font-bold"><UsersRound className="size-5" />{c.present === null ? "Attendance pending" : c.present.length + " of " + c.enrolled + " present"}</p>
                  {!!c.present?.length && <p className="mt-1 text-sm wrap-anywhere text-muted">{c.present.join(", ")}</p>}
                </div>
                {c.online && <LinkButton href={"/classes/" + c.id}>Open room</LinkButton>}
              </div>
            </Card>;
          })}
        </section>
        <section><h2 className="mb-3 text-xl font-bold">Up next today</h2>
          <Card className="divide-y divide-line px-5">
            {!next.length && <p className="py-5 text-muted">No more classes scheduled today.</p>}
            {next.slice(0, 6).map(c => <div key={c.id} className="flex items-center gap-4 py-4">
              <time className="shrink-0 font-bold tabular-nums text-brand">{indiaTime(new Date(c.start))}</time>
              <div className="min-w-0"><h3 className="font-bold wrap-anywhere">{c.title}</h3><p className="text-muted">{[c.batch, c.location].filter(Boolean).join(" · ")}</p></div>
            </div>)}
          </Card>
        </section>
      </div>
      <section><h2 className="mb-3 text-xl font-bold">Recent activity</h2>
        <Card className="overflow-hidden px-4">
          {!activity.length && <p className="py-4 text-muted">Waiting for activity.</p>}
          <ol aria-live="polite" className="divide-y divide-line">{activity.slice(0, 10).map(e => {
            const { line, detail } = activityText(e, false);
            const Icon = icons[e.kind] ?? Activity;
            return <li key={e.id} data-event-id={e.id} data-created-at={+new Date(e.createdAt)} className="flex items-center gap-3 py-3 motion-safe:animate-[gc-slide-in-right_320ms_ease-out]">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-brand-tint text-brand"><Icon className="size-4" /></span>
              <div className="min-w-0 flex-1 wrap-anywhere"><strong>{line}</strong>{detail && <p className="text-sm text-muted">{detail}</p>}</div>
              <time className="shrink-0 tabular-nums text-muted text-xs">{indiaTime(new Date(e.createdAt))}</time>
            </li>;
          })}</ol>
        </Card>
      </section>
    </div>
    </>}
  </div>;
}
