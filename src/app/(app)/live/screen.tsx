"use client";

import { useEffect, useRef, useState } from "react";
import { Activity, BookOpen, CheckCheck, IndianRupee, Maximize2, Minimize2, Radio, ShoppingBag, UserPlus, UsersRound, Video } from "lucide-react";
import { Badge, Button, Card, LinkButton, PageHeader } from "@/components/ui";
import { CountUp } from "@/components/ui/stat-tile";
import { useLive } from "@/components/live/feed";
import { indiaTime } from "@/lib/live";
import { formatINR } from "@/lib/money";
import type { centreNow } from "@/server/live-dashboard";

const labels: Record<string, [string, typeof Activity]> = {
  class_started: ["Live class started", Video], class_ended: ["Live class ended", Video], class_planned: ["Class scheduled", BookOpen],
  class_cancelled: ["Class cancelled", BookOpen], class_moved: ["Class moved", BookOpen], attendance_saved: ["Attendance saved", CheckCheck],
  viewer_joined: ["Student joined a class", UsersRound], admission_requested: ["Admission requested", UserPlus],
  student_added: ["Student added", UserPlus], notice_posted: ["Notice posted", Activity], payment_recorded: ["Payment recorded", IndianRupee],
  refund_recorded: ["Refund recorded", IndianRupee], order_placed: ["Order placed", ShoppingBag], bill_paid: ["Bill paid", IndianRupee], test_submitted: ["Test submitted", CheckCheck],
};

type Data = Awaited<ReturnType<typeof centreNow>>;
export function LiveDashboard({ data, sample }: { data: Data; sample: boolean }) {
  const [wall, setWall] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const cursor = data.events[0]?.id ?? 0;
  const { offline, incoming } = useLive(cursor, true);
  const activity = [...incoming.filter(e => e.id > cursor), ...data.events];
  useEffect(() => {
    const change = () => setWall(document.fullscreenElement === ref.current);
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setWall(false); };
    document.addEventListener("fullscreenchange", change);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("fullscreenchange", change); document.removeEventListener("keydown", esc); };
  }, []);
  const running = data.classes.filter(c => c.running);
  const next = data.classes.filter(c => !c.running);
  const metrics = [["Net collections", data.net], ["Admission requests", data.admissions], ["Orders placed", data.orders], ["Live viewers", data.viewers]] as const;
  return <div ref={ref} className={wall ? "fixed inset-0 z-[100] overflow-auto bg-background p-6 text-xl lg:p-10 [&_h1]:text-4xl [&_h2]:text-3xl" : ""}>
    <PageHeader title={wall ? "Gaurav Classes" : "Live dashboard"} subtitle={new Date(data.now).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Kolkata" }) + " · " + indiaTime(new Date(data.now)) + " IST" + (sample ? " · Sample" : "")}
      actions={<div className="flex flex-wrap items-center gap-2">
        <Badge tone={offline ? "warn" : "ok"}><Radio className="size-4" />{offline ? "Reconnecting" : "Live"}</Badge>
        {!wall && <LinkButton size="sm" href="/classes">Live classes</LinkButton>}
        <Button size="sm" variant="secondary" onClick={() => {
          if (wall) { if (document.fullscreenElement) void document.exitFullscreen(); setWall(false); }
          else { setWall(true); void ref.current?.requestFullscreen?.().catch(() => {}); }
        }}>{wall ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}{wall ? "Exit wall" : "Wall mode"}</Button>
      </div>} />
    <Card className="mb-5 grid grid-cols-2 gap-px overflow-hidden bg-line lg:grid-cols-[1.3fr_1fr_1fr_1fr]">
      {metrics.map(([label, n], i) => <div className="bg-surface p-4 sm:p-5" key={label}>
        <div className={wall ? "text-muted" : "text-sm font-semibold text-muted"}>{label}</div>
        <div className={"mt-1 font-display font-bold tracking-tight tabular-nums " + (wall ? "text-5xl" : "text-2xl sm:text-4xl") + (i ? "" : " text-brand")}>
          <CountUp value={n} format={i ? undefined : formatINR} />
        </div>
      </div>)}
    </Card>
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.8fr)_minmax(20rem,1fr)]">
      <div className="space-y-5">
        <section className="space-y-3">
          <h2 className="flex items-center gap-2 text-xl font-bold">Running now <Badge tone="brand">{running.length}</Badge></h2>
          {!running.length && <Card className="p-6 text-muted">No classes running right now.</Card>}
          {running.map(c => {
            const elapsed = Math.max(0, Math.floor((data.now - c.start) / 60000));
            const progress = Math.min(100, elapsed * 100 / c.duration);
            return <Card key={c.id} className="space-y-4 p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-2 font-bold text-brand">{c.online && <Radio className="size-5" />}{c.location}</span>
                <span className="font-semibold tabular-nums text-muted">{elapsed} min {elapsed > c.duration ? "· overtime" : "of " + c.duration}</span>
              </div>
              <div><h3 className={"font-bold wrap-anywhere " + (wall ? "text-5xl" : "text-2xl sm:text-3xl")}>{c.title}</h3>
                <p className="mt-1 text-muted">{c.batch}</p></div>
              <div>
                <div role="progressbar" aria-label="Class progress" aria-valuenow={Math.round(progress)} className="h-2.5 rounded-full bg-surface-2">
                  <div className="h-full origin-left rounded-full bg-brand transition-[width] duration-700 motion-safe:animate-[gc-grow_650ms_ease-out]" style={{ width: progress + "%" }} />
                </div>
                <div className="mt-2 flex justify-between font-semibold tabular-nums text-muted"><span>{indiaTime(new Date(c.start))}</span><span>{indiaTime(new Date(c.start + c.duration * 60000))}</span></div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 font-bold"><UsersRound className="size-5" />{c.present === null ? "Attendance pending" : c.present.length + (c.online ? " in room" : " present")}</p>
                  {!wall && !!c.present?.length && <p className="mt-1 text-sm break-words text-muted">{c.present.join(", ")}</p>}
                </div>
                {!wall && c.online && <LinkButton size="sm" variant="secondary" href={"/classes/" + c.id}>Open room</LinkButton>}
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
          <ol aria-live="polite" className="divide-y divide-line">{activity.slice(0, wall ? 7 : 10).map(e => {
            const [title, Icon] = labels[e.kind] ?? ["Centre update", Activity];
            return <li key={e.id} data-event-id={e.id} className="flex items-center gap-3 py-3 motion-safe:animate-[gc-slide-in-right_320ms_ease-out]">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-brand-tint text-brand"><Icon className="size-4" /></span>
              <span className="flex-1 font-semibold">{title}</span>
              <time className={"shrink-0 tabular-nums text-muted " + (wall ? "" : "text-xs")}>{indiaTime(new Date(e.createdAt))}</time>
            </li>;
          })}</ol>
        </Card>
      </section>
    </div>
  </div>;
}
