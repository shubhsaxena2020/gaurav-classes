"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { X } from "lucide-react";
import s from "./intro.module.css";
import ride from "./ride.module.css";

export function AutoRide() {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const meter = useRef<HTMLSpanElement>(null);
  const street = useRef<ReturnType<typeof import("./street").createStreet> | null>(null);
  const [open, setOpen] = useState(false);
  const [speed, setSpeed] = useState<number>();
  const queuedSpeed = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!open || !canvas.current || !meter.current) return;
    const surface = canvas.current;
    const counter = meter.current;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reduced.matches) return;
    const context = surface.getContext("webgl2", { antialias: true, alpha: true });
    if (!context) return;
    let closed = false;
    function stop() {
      closed = true;
      street.current?.dispose();
      street.current = null;
      surface.hidden = true;
      counter.hidden = true;
    }
    reduced.addEventListener("change", stop);
    surface.addEventListener("webglcontextlost", stop);
    import("./street").then(({ createStreet }) => {
      if (closed) return;
      street.current = createStreet(surface, context, counter);
      surface.hidden = false;
      counter.hidden = false;
      counter.textContent = "6 km to class";
      if (queuedSpeed.current) street.current.drive(queuedSpeed.current);
    }).catch(stop);
    return () => {
      reduced.removeEventListener("change", stop);
      surface.removeEventListener("webglcontextlost", stop);
      stop();
    };
  }, [open]);

  return (
    <>
      <button className={s.ride} aria-haspopup="dialog"
        onClick={() => { queuedSpeed.current = undefined; setSpeed(undefined); setOpen(true); dialog.current?.showModal(); }}>
        <svg className={s.streaks} viewBox="0 0 700 560" aria-hidden>
          <path d="m122 218-62-26 9-13Zm-9 14-82 1 3-13Zm8 14-58 22-4-12Z" />
          <path d="M515 173 690 139 515 184ZM508 199l151-14-147 25Zm11 33 97-3-91 12Z" />
          <path d="M127 90q-1 28-30 35 28 0 32 34 4-30 34-34-32-3-36-35ZM618 350q-2 24-24 28 22 0 24 27 4-24 27-27-24-4-27-28Z" />
        </svg>
        <picture>
          <source media="(max-width: 700px)" srcSet="/brand/kanpur-auto-small.webp" />
          <Image src="/brand/kanpur-auto.webp" width={1050} height={1050} alt="" unoptimized loading="eager" fetchPriority="high" draggable="false" />
        </picture>
        <span className={s.try}>
          <svg viewBox="0 0 110 70" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden>
            <path d="M107 28Q92 62 64 53C29 43 61 15 66 39Q67 67 9 12M8 29 6 7l23 6" />
          </svg>
          Try a sum!
        </span>
      </button>
      <dialog ref={dialog} aria-labelledby="problem" className={ride.challenge} onClose={() => setOpen(false)}>
        <button className={s.close} onClick={() => dialog.current?.close()} aria-label="Close challenge"><X /></button>
        <div className={ride.view} aria-hidden>
          <canvas ref={canvas} hidden />
          <span ref={meter} hidden />
        </div>
        <div className={ride.lesson}>
          <span className={s.sample}>Sample</span>
          <h2 id="problem">Race the clock</h2>
          <p>Class starts in 15 minutes. You’re 6 km away. What average speed gets the auto there exactly on time?</p>
          <div className={s.speeds}>
            {[18, 24, 30].map(value => <button key={value} aria-pressed={value === speed}
              onClick={() => { queuedSpeed.current = value; setSpeed(value); street.current?.drive(value); }}>{value} km/h</button>)}
          </div>
          <div role="status" className={s.solution}>
            {speed ? <>
              <strong>{speed === 24 ? "Right on time!" : speed < 24 ? "Five minutes late." : "Three minutes early."}</strong>
              <p>{speed === 24 ? "15 minutes is a quarter of an hour. At that pace, four trips of 6 km make 24 km in an hour." :
                `At ${speed} km/h, the trip takes ${360 / speed} minutes. Try ${speed < 24 ? "a higher" : "a lower"} speed.`}</p>
            </> : <p>Think about how many 15-minute trips fit in one hour.</p>}
          </div>
        </div>
      </dialog>
    </>
  );
}
