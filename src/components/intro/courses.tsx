"use client";

import Image from "next/image";
import { useRef, useState } from "react";
import { ArrowUpRight, Phone, X } from "lucide-react";
import Link from "@/components/ui/link";
import { centre, exams } from "./centre";
import s from "./intro.module.css";

export function Courses() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [exam, setExam] = useState("");
  return (
    <section id="courses" className={s.courses}>
      <h2>Choose your exam</h2>
      <div className={s.grid}>
        {exams.map(name => {
          const isSSC = name === "SSC";
          const content = <>
            <span>{name}</span>
            <Image src={`/brand/${name.toLowerCase()}.webp`} alt="" width={420} height={420} unoptimized />
            {isSSC ? <ArrowUpRight aria-hidden /> : <Phone aria-hidden />}
          </>;
          // A document navigation carries the miniature into the course hero via the browser's view transition.
          return isSSC
            ? <a key={name} href="/courses/ssc" aria-label="SSC course">{content}</a>
            : <button key={name} aria-label={`Ask about ${name} coaching`} aria-haspopup="dialog"
                onClick={() => { setExam(name); dialog.current?.showModal(); }}>{content}</button>;
        })}
      </div>
      <dialog ref={dialog} aria-labelledby="enquiry" className={s.enquiry}>
        <button className={s.close} onClick={() => dialog.current?.close()} aria-label="Close"><X /></button>
        <h3 id="enquiry">{exam} coaching</h3>
        <p>Call Gaurav Classes in {centre.city} to check which {exam} batch fits your plans, what it costs and when it starts.</p>
        <a href={`tel:+91${centre.phones[0]}`} className={s.action}><Phone />{centre.phones[0]}</a>
        <Link href="/register">Request admission <ArrowUpRight /></Link>
      </dialog>
    </section>
  );
}
