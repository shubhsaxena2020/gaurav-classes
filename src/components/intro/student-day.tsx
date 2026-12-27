"use client";

import { useState } from "react";
import Image from "next/image";
import { ArrowUpRight, BookOpenCheck, CalendarDays, NotebookText, Radio, ReceiptText } from "lucide-react";
import Link from "@/components/ui/link";
import s from "./intro.module.css";
import d from "./student-day.module.css";

const screens = [
  { id: "timetable", title: "Timetable", icon: CalendarDays, text: "Check your next class, the teacher and any changes to your batch timetable." },
  { id: "live", title: "Live class", icon: Radio, text: "Join a live lesson and raise your hand when you need help." },
  { id: "study", title: "Study", icon: NotebookText, text: "Practise with worked answers. Look for notes and recordings shared by your teacher." },
  { id: "tests", title: "Tests", icon: BookOpenCheck, text: "Take a timed test. Review your marks and the solutions when your teacher releases them." },
  { id: "fees", title: "Parents", icon: ReceiptText, text: "Use a linked parent login to check attendance, test marks and fee receipts." },
];

export function StudentDay() {
  const [current, select] = useState(screens[0]);
  return (
    <section className={d.day} id="app">
      <div className={d.copy}>
        <h2>What every student gets</h2>
        <p>Use the app for your timetable, live classes, recordings, notes and tests with solutions. Parents can check attendance and fee receipts.</p>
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
          <Image key={current.id} src={`/screens/${current.id}.webp`} alt={`Sample student app screen showing ${current.title.toLowerCase()}`} width={390} height={844} unoptimized />
        </div>
        <Image className={d.alarm} src="/brand/alarm.webp" alt="" width={560} height={560} unoptimized />
        <span className={s.sample}>Sample</span>
      </div>
      <div className={d.links}>
        <Link className={s.action} href="/student-app">Explore the app <ArrowUpRight /></Link>
        <Link href="/login">Student login <ArrowUpRight /></Link>
      </div>
    </section>
  );
}
