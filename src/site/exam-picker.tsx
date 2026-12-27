"use client";

import { useRef, useState } from "react";
import { centre } from "./centre";

export function Exams() {
  const [index, select] = useState(0);
  const [back,flip]=useState(false);
  const drag = useRef({ x:0, origin:0, start:0, time:0, speed:0 });
  const exams = centre.exams;
  const [title, name, fit, papers] = exams[index];
  const wrap = (i: number) => (i % exams.length + exams.length) % exams.length;
  function choose(i:number){
    select(wrap(i));
    flip(false);
  }
  return (
    <section id="exams" className="hold" data-index={index} data-back={back}>
      <div className="frame">
        <header><p className="caption"><i/>02 / 08 · Exam guide</p><h2>Pick your exam.</h2>
          <p className="caption">Drag to turn · Tap to flip</p>
        </header>
        <button type="button" className="art deck" aria-label={title+" admit card. Flip to "+(back?"front":"exam details")}
          aria-pressed={back} aria-describedby="exam-details"
          onKeyDown={e=>{
            if(e.key==="ArrowLeft" || e.key==="ArrowRight"){
              e.preventDefault();
              choose(index+(e.key==="ArrowLeft"?-1:1));
            }
          }}
          onPointerDown={e => {
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { x:e.clientX, origin:e.clientX, start:index, time:e.timeStamp, speed:0 };
          }}
          onPointerMove={e => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const d = drag.current;
            if(Math.abs(e.clientX-d.origin)<5 && d.x===d.origin)return;
            const delta = d.x - e.clientX;
            d.speed = delta / Math.max(16, e.timeStamp - d.time);
            d.time=e.timeStamp;
            d.x=e.clientX;
            d.start += delta / Math.min(innerWidth*.46,320);
            e.currentTarget.dataset.drag = String(d.start);
            choose(Math.round(d.start));
          }}
          onLostPointerCapture={e => {
            const d = drag.current;
            if(!e.currentTarget.dataset.drag)return;
            delete e.currentTarget.dataset.drag;
            choose(Math.round(d.start + (e.timeStamp - d.time < 90 ? Math.max(-2, Math.min(2, d.speed*.52)) : 0)));
          }}
          onClick={e => {
            if(e.detail && Math.abs(e.clientX-drag.current.origin)>=5)return;
            const dx=e.clientX-innerWidth/2;
            if(e.detail && e.currentTarget.offsetWidth===innerWidth && Math.abs(dx)>innerHeight*.265) choose(index+Math.sign(dx));
            else flip(!back);
          }}>
          <span className="stub" aria-hidden>
            <span>{centre.name} ★ {centre.city}</span>{title}<i/>
          </span>
          <span id="exam-details" aria-live="polite"><strong>{name}</strong>{fit}<span>Sample paper · {papers}</span></span>
        </button>
        <div className="options">
          {exams.map(([label], i) => <button key={label} aria-pressed={index === i} onClick={() => choose(i)}>{label}</button>)}
        </div>
      </div>
    </section>
  );
}
