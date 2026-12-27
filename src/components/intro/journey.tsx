"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { MoveHorizontal, RotateCcw } from "lucide-react";
import Link from "@/components/ui/link";
import s from "./journey.module.css";

const stops = [
  ["Compare exams", "/exams"],
  ["Check batch times", "/batches-and-timetable"],
  ["Get free notes", "/study-material"],
];

export function Journey() {
  const [stopIndex, setStopIndex] = useState(0);
  const track = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const range = useRef<HTMLInputElement>(null);
  const replay = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const section = track.current!;
    const surface = canvas.current!;
    const slider = range.current!;
    const button = replay.current!;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let street: ReturnType<typeof import("./street").createStreet> | undefined;
    let pending = false;
    let disposed = false;
    let progress = 0;
    let target = 0;
    let replayStart = 0;
    let frame = 0;
    let drag: { x: number; start: number } | undefined;
    let manual: { scroll: number; value: number } | undefined;

    function draw(time: number) {
      frame = 0;
      if (!street) return;
      if (replayStart) {
        progress = target = Math.min(1, (time - replayStart) / 3300);
        if (progress >= 1) replayStart = 0;
      } else {
        progress += (target - progress) * .17;
        if (Math.abs(target - progress) < .0004) progress = target;
      }
      street.seek(progress);
      setStopIndex(Math.round(progress * (stops.length - 1)));
      slider.value = String(Math.round(target * 100));
      if (replayStart || progress !== target) requestDraw();
    }
    function requestDraw() {
      if (!frame) frame = requestAnimationFrame(draw);
    }
    function seek(value: number, byHand = false) {
      replayStart = 0;
      target = Math.max(0, Math.min(1, value));
      if (byHand) manual = { scroll: position(), value: target };
      requestDraw();
    }
    function position() {
      const { top, height } = section.getBoundingClientRect();
      return (innerHeight * .8 - top) / (innerHeight * .6 + height);
    }
    function follow() {
      if (!street || drag) return;
      const { top, height } = surface.getBoundingClientRect();
      if (top > innerHeight || top < -height) {
        cancelAnimationFrame(frame);
        frame = replayStart = 0;
        return;
      }
      const scroll = position();
      if (scroll <= 0 || scroll >= 1) manual = undefined;
      // After a scrub, use the remaining scroll distance to reach either end without snapping back.
      if (manual && manual.scroll > 0 && manual.scroll < 1) {
        const { scroll: at, value } = manual;
        seek(scroll < at ? value * scroll / at : value + (1 - value) * (scroll - at) / (1 - at));
      } else seek(scroll);
    }
    function startDrag(event: PointerEvent) {
      if (!event.isPrimary) return;
      surface.setPointerCapture(event.pointerId);
      drag = { x: event.clientX, start: progress };
      seek(progress, true);
    }
    function move(event: PointerEvent) {
      if (drag && event.isPrimary) seek(drag.start + (drag.x - event.clientX) / (surface.clientWidth * .65), true);
    }
    function release() { drag = undefined; }
    function scrub() { seek(Number(slider.value) / 100, true); }
    function play() { manual = undefined; replayStart = performance.now(); requestDraw(); }
    function stop() {
      cancelAnimationFrame(frame);
      frame = replayStart = 0;
      street?.dispose();
      street = undefined;
      manual = undefined;
      surface.removeAttribute("data-ready");
    }
    async function load() {
      if (reduced.matches) return stop();
      const rect = section.getBoundingClientRect();
      if (pending || street || disposed || rect.top > innerHeight || rect.bottom < 0) return;
      const context = surface.getContext("webgl2", { antialias: true, alpha: true });
      if (!context) return;
      pending = true;
      try {
        const { createStreet } = await import("./street");
        if (disposed || reduced.matches || context.isContextLost()) return;
        street = createStreet(surface, context);
        follow();
        progress = target;
        surface.dataset.ready = "";
      } catch {
        stop();
      } finally { pending = false; }
    }
    const near = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) void load();
    });
    near.observe(section);
    window.addEventListener("scroll", follow, { passive: true });
    window.addEventListener("resize", follow);
    reduced.addEventListener("change", load);
    surface.addEventListener("webglcontextlost", stop);
    surface.addEventListener("pointerdown", startDrag);
    surface.addEventListener("pointermove", move);
    surface.addEventListener("lostpointercapture", release);
    slider.addEventListener("input", scrub);
    button.addEventListener("click", play);
    return () => {
      disposed = true;
      near.disconnect();
      window.removeEventListener("scroll", follow);
      window.removeEventListener("resize", follow);
      reduced.removeEventListener("change", load);
      surface.removeEventListener("webglcontextlost", stop);
      surface.removeEventListener("pointerdown", startDrag);
      surface.removeEventListener("pointermove", move);
      surface.removeEventListener("lostpointercapture", release);
      slider.removeEventListener("input", scrub);
      button.removeEventListener("click", play);
      stop();
    };
  }, []);

  return (
    <section ref={track} className={s.track} aria-label="A miniature ride through Kanpur">
      <div className={s.trip}>
        <div className={s.poster}>
          <Image src="/brand/kanpur-street.webp" alt="A miniature auto carrying maths books over a river bridge in Kanpur" fill unoptimized />
        </div>
        <canvas ref={canvas} aria-hidden />
        <nav className={s.stops} aria-label="Class information">
          {stops.map(([label, href], i) => (
            <Link key={href} href={href} data-current={i === stopIndex}>{label}</Link>
          ))}
        </nav>
        <div className={s.controls}>
          <label><MoveHorizontal /> Drag to drive
            <input type="range" min="0" max="100" defaultValue="0" ref={range} aria-label="Ride to class" />
          </label>
          <button type="button" ref={replay} aria-label="Replay the ride"><RotateCcw /></button>
        </div>
      </div>
    </section>
  );
}
