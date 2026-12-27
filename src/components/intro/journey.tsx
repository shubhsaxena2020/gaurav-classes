"use client";

import { useEffect, useRef } from "react";
import Image from "next/image";
import { MoveHorizontal, RotateCcw } from "lucide-react";
import s from "./journey.module.css";

export function Journey() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const range = useRef<HTMLInputElement>(null);
  const replay = useRef<HTMLButtonElement>(null);

  useEffect(() => {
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

    function draw(time: number) {
      frame = 0;
      if (!street) return;
      if (replayStart) {
        progress = target = Math.min(1, (time - replayStart) / 4700);
        if (progress >= 1) replayStart = 0;
      } else {
        progress += (target - progress) * .17;
        if (Math.abs(target - progress) < .0004) progress = target;
      }
      street.seek(progress);
      slider.value = String(Math.round(target * 100));
      if (replayStart || progress !== target) requestDraw();
    }
    function requestDraw() {
      if (!frame) frame = requestAnimationFrame(draw);
    }
    function seek(value: number) {
      replayStart = 0;
      target = Math.max(0, Math.min(1, value));
      requestDraw();
    }
    function follow() {
      if (!street || drag) return;
      const { top, height } = surface.getBoundingClientRect();
      if (top > innerHeight || top < -height) {
        cancelAnimationFrame(frame);
        frame = replayStart = 0;
        return;
      }
      // Finish while the school sign is still in view, before the street leaves the top.
      const entry = innerHeight - Math.min(height * .58, innerHeight * .48);
      seek(1 - top / entry);
    }
    function startDrag(event: PointerEvent) {
      if (!event.isPrimary) return;
      surface.setPointerCapture(event.pointerId);
      drag = { x: event.clientX, start: progress };
      seek(progress);
    }
    function move(event: PointerEvent) {
      if (drag && event.isPrimary) seek(drag.start + (drag.x - event.clientX) / (surface.clientWidth * .65));
    }
    function release() { drag = undefined; }
    function scrub() { seek(Number(slider.value) / 100); }
    function play() { replayStart = performance.now(); requestDraw(); }
    function stop() {
      cancelAnimationFrame(frame);
      frame = replayStart = 0;
      street?.dispose();
      street = undefined;
      surface.removeAttribute("data-ready");
    }
    async function load() {
      if (reduced.matches) return stop();
      if (pending || street || disposed || surface.getBoundingClientRect().top > innerHeight + 400) return;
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
    }, { rootMargin: "400px" });
    near.observe(surface);
    window.addEventListener("scroll", follow, { passive: true });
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
    <section className={s.trip} aria-label="A miniature ride through Kanpur">
      <Image src="/brand/kanpur-street.webp" alt="A miniature auto carrying maths books over a river bridge in Kanpur" fill unoptimized />
      <canvas ref={canvas} aria-hidden />
      <h2>Off to class!</h2>
      <div className={s.controls}>
        <label><MoveHorizontal /> Drag to drive
          <input type="range" min="0" max="100" defaultValue="0" ref={range} aria-label="Journey to class" />
        </label>
        <button type="button" ref={replay} aria-label="Replay the ride"><RotateCcw /></button>
      </div>
    </section>
  );
}
