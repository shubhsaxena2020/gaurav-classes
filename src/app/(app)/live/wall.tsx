"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Clock3, Minimize2, Radio, UsersRound } from "lucide-react";
import { activityText } from "@/components/live/activity";
import type { EventRow } from "@/components/live/feed";
import { indiaTime } from "@/lib/live";
import type { Data } from "./screen";
import "./wall.css";

const clock = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", second: "2-digit" });

function Lesson({ lesson: c, now }: { lesson: Data["classes"][number]; now: number }) {
  const elapsed = Math.max(0, Math.floor((now - c.start) / 60000));
  const pct = Math.min(100, 100 * elapsed / c.duration);
  return <article className="gc-tv-lesson">
    <div className="gc-tv-row">
      <strong className="gc-tv-red">{c.location}</strong>
      <span>{indiaTime(new Date(c.start))} – {indiaTime(new Date(c.start + c.duration * 60000))}</span>
    </div>
    <div><h3>{c.title}</h3><p>{c.batch}</p></div>
    <div className="gc-tv-bubbles" role="progressbar" aria-label="Class progress" aria-valuenow={Math.round(pct)}>
      {Array.from({ length: 20 }, (_, i) => <i key={i} data-filled={i < Math.floor(pct / 5)} />)}
    </div>
    <div className="gc-tv-row">
      <strong className="flex items-center gap-3"><UsersRound size={30} />{c.present ? c.present.length + " of " + c.enrolled + " present" : "Attendance pending"}</strong>
      <span>{elapsed} / {c.duration} min</span>
    </div>
  </article>;
}

export function Wall({ data, activity, sample, offline, numbers, exit }: {
  data: Data; activity: EventRow[]; sample: boolean; offline: boolean; numbers: ReactNode; exit: () => void;
}) {
  const [now, setNow] = useState(Date.now);
  const [seen, setSeen] = useState(() => Math.max(0, ...activity.map(e => e.id)));
  const pending = activity.filter(e => e.id > seen).sort((a, b) => a.id - b.id)[0];
  const banner = pending && activityText(pending, true);
  const incoming = pending?.id;
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    if (!incoming) return;
    const id = setTimeout(() => setSeen(incoming), 5000);
    return () => clearTimeout(id);
  }, [incoming]);
  const running = data.classes.filter(c => c.running);
  const page = Math.floor(now / 12000);
  const offset = (page % Math.max(1, Math.ceil(running.length / 2))) * 2;
  const strip = (page % Math.max(1, Math.ceil(data.day.length / 4))) * 4;
  const next = data.classes.find(c => !c.running);
  return <div className="gc-tv-wall">
    <header className="gc-tv-row">
      <div className="flex items-center gap-5">
        <h1>Gaurav Classes</h1>
        <span className="gc-tv-live"><Radio size={28} />{offline ? "Reconnecting" : "Live"}</span>
        {sample && <span>Sample</span>}
      </div>
      <div className="flex items-center gap-5">
        <time className="gc-tv-clock">{clock.format(now)}</time> IST
        <button aria-label="Exit wall" title="Exit wall" onClick={exit}><Minimize2 size={30} /></button>
      </div>
    </header>
    <section className="gc-tv-metrics">{numbers}</section>
    <div className="gc-tv-main">
      <section className="gc-tv-column">
        <h2>Running now <span> / {running.length}</span></h2>
        <div className="gc-tv-lessons">
          {running.slice(offset, offset + 2).map(c => <Lesson key={c.id} lesson={c} now={now} />)}
          {!running.length && <article className="gc-tv-lesson"><strong>No classes running</strong><h3>{next?.title ?? "Done for today"}</h3>{next && <p>Up next at {indiaTime(new Date(next.start))}</p>}</article>}
        </div>
      </section>
      <section className="gc-tv-column">
        <h2>Recent activity</h2>
        <ol className="gc-tv-events" aria-live="polite">
          {activity.filter(e => e.id <= seen).slice(0, 5).map(e => {
            const { line, detail } = activityText(e, true);
            return <li key={e.id} data-event-id={e.id} className="gc-tv-row">
              <div className="min-w-0"><strong>{line}</strong>{detail && <p>{detail}</p>}</div>
              <time>{indiaTime(new Date(e.createdAt))}</time>
            </li>;
          })}
        </ol>
      </section>
    </div>
    {banner ? <div key={incoming} className="gc-tv-banner" role="status"><Radio size={48} /><div><strong>{banner.line}</strong><p>{banner.detail}</p></div></div> :
      <section className="gc-tv-strip">
        <h2><Clock3 size={30} /> Today</h2>
        {data.day.slice(strip, strip + 4).map(c => <div key={c.id} data-live={running.some(r => r.id === c.id)}>
          <time>{indiaTime(new Date(c.start))}</time><p>{c.title}</p></div>)}
        {!data.day.length && <p>No classes scheduled today</p>}
      </section>}
  </div>;
}
