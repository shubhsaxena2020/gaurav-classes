"use client";

import { useRef, useState } from "react";
import { centre } from "./centre";

export function Exams() {
  const [index, select] = useState(0);
  const drag = useRef({ x:0, origin:0, start:0, time:0, speed:0 });
  const exams = centre.exams;
  const [title, name, fit, papers] = exams[index];
  const wrap = (i: number) => (i % exams.length + exams.length) % exams.length;
  return (
    <section id="exams" data-index={index}>
      <div className="frame">
        <div className="copy">
          <p className="caption"><i/>02 / 08 · Exam guide</p>
          <h2>Pick <em>your exam.</em></h2>
          <div className="options">
            {exams.map(([label], i) => <button key={label} aria-pressed={index === i} onClick={() => select(i)}>{label}</button>)}
          </div>
          <div className="description" aria-live="polite">
            <h3>{name}</h3><p>{fit}</p>
            <p><small>Sample paper</small> {papers}</p>
          </div>
        </div>
        <button type="button" className="art deck" aria-label={title + " admit card. Drag or tap for next exam."}
          onPointerDown={e => {
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { x:e.clientX, origin:e.clientX, start:index, time:e.timeStamp, speed:0 };
          }}
          onPointerMove={e => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const d = drag.current;
            const delta = d.x - e.clientX;
            d.speed = delta / Math.max(16, e.timeStamp - d.time);
            d.time=e.timeStamp;
            d.x=e.clientX;
            d.start += delta / 100;
            e.currentTarget.dataset.drag = String(d.start);
            select(wrap(Math.round(d.start)));
          }}
          onLostPointerCapture={e => {
            const d = drag.current;
            delete e.currentTarget.dataset.drag;
            select(wrap(Math.round(d.start + (e.timeStamp - d.time < 90 ? Math.max(-2, Math.min(2, d.speed)) : 0))));
          }}
          onClick={e => { if (!e.detail || Math.abs(e.clientX - drag.current.origin) < 5) select(wrap(index + 1)); }}>
          <span className="stub" aria-hidden>{title}</span>
          <span className="caption">← &nbsp; Drag the cards &nbsp; →</span>
        </button>
      </div>
    </section>
  );
}
