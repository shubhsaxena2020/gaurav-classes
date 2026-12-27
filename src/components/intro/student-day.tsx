"use client";

import { useState } from "react";
import Image from "next/image";
import { ArrowUpRight, BookOpenCheck, CalendarDays, Radio } from "lucide-react";
import Link from "@/components/ui/link";
import s from "./intro.module.css";
import d from "./student-day.module.css";

const screens = [
  { id: "classes", title: "Live classes", icon: Radio, text: "See which class is live and join straight from your batch’s list." },
  { id: "week", title: "Timetable", icon: CalendarDays, text: "Plan the week around your classes. Check the time, room and teacher for each session." },
  { id: "tests", title: "Tests", icon: BookOpenCheck, text: "See what’s open, take a timed test and come back for your result." },
];

export function StudentDay() {
  const [current, select] = useState(screens[0]);
  return (
    <section className={d.day} id="app">
      <div className={d.copy}>
        <h2>Student app</h2>
        <div role="group" aria-label="Preview a student screen" className={d.choices}>
          {screens.map(screen => (
            <button key={screen.id} type="button" aria-pressed={current === screen} onClick={() => select(screen)}>
              <screen.icon aria-hidden />{screen.title}
            </button>
          ))}
        </div>
        <p role="status">{current.text}</p>
      </div>
      <div className={d.stage}>
        <div className={d.phone}>
          <Image key={current.id} src={`/brand/student-${current.id}.webp`} alt={`Sample student app screen showing ${current.title.toLowerCase()}`} width={780} height={1688} unoptimized />
        </div>
        <Image className={d.alarm} src="/brand/alarm.webp" alt="" width={560} height={560} unoptimized />
        <span className={s.sample}>Sample</span>
      </div>
      <div className={d.links}>
        <Link className={s.action} href="/student-app">Explore the app <ArrowUpRight /></Link>
        <Link href="/demo">Try the demo <ArrowUpRight /></Link>
      </div>
    </section>
  );
}
