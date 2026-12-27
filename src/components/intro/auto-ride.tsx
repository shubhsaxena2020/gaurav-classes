"use client";

import { useRef, useState } from "react";
import Image from "next/image";
import { X } from "lucide-react";
import s from "./intro.module.css";

export function AutoRide() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [speed, setSpeed] = useState<number>();
  return (
    <>
      <button className={s.ride} aria-label="Try a maths challenge" aria-haspopup="dialog"
        onClick={() => { setSpeed(undefined); dialog.current?.showModal(); }}>
        <svg className={s.streaks} viewBox="0 0 700 560" aria-hidden>
          <path d="m122 218-62-26 9-13Zm-9 14-82 1 3-13Zm8 14-58 22-4-12Z" />
          <path d="M515 173 690 139 515 184ZM508 199l151-14-147 25Zm11 33 97-3-91 12Z" />
          <path d="M185 73q-1 28-30 35 28 0 32 34 4-30 34-34-32-3-36-35ZM574 366q-2 34-35 40 32 0 35 39 4-35 37-39-33-4-37-40Z" />
        </svg>
        <Image src="/brand/kanpur-auto.webp" width={1050} height={1050} alt="" unoptimized loading="eager" fetchPriority="high" draggable="false" />
        <span className={s.try}>
          <svg viewBox="0 0 110 70" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden>
            <path d="M107 28Q92 62 64 53C29 43 61 15 66 39Q67 67 9 12M8 29 6 7l23 6" />
          </svg>
          Try a sum!
        </span>
      </button>
      <dialog ref={dialog} aria-labelledby="problem" className={s.challenge}>
        <button className={s.close} onClick={() => dialog.current?.close()} aria-label="Close challenge"><X /></button>
        <span className={s.sample}>Sample</span>
        <h2 id="problem">Catch the class</h2>
        <p>Class starts in 15 minutes. You’re 6 km away. What average speed gets the auto there exactly on time?</p>
        <div className={s.speeds}>
          {[18, 24, 30].map(value => <button key={value} aria-pressed={value === speed}
            onClick={() => setSpeed(value)}>{value} km/h</button>)}
        </div>
        <div role="status" className={s.solution}>
          {speed && <>
            <strong>{speed === 24 ? "Right on time!" : speed < 24 ? "Five minutes late." : "Three minutes early."}</strong>
            <p>{speed === 24 ? "15 minutes is a quarter of an hour. At that pace, four trips of 6 km make 24 km in an hour." :
              `At ${speed} km/h, the trip takes ${360 / speed} minutes. Try ${speed < 24 ? "a higher" : "a lower"} speed.`}</p>
          </>}
        </div>
      </dialog>
    </>
  );
}
