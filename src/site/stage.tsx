"use client";

import { useEffect, useRef } from "react";

export function Stage() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let dispose: (() => void) | undefined;
    let closed = false;
    async function mount() {
      dispose?.();
      dispose=undefined;
      if (motion.matches || !canvas.getContext("webgl2", { alpha:true, stencil:true, antialias:false, powerPreference:"high-performance" })) return;
      performance.mark("omr-load-3d");
      const { start } = await import("./world");
      if (!closed && !motion.matches) dispose = start(canvas);
    }
    const id = requestAnimationFrame(() => void mount().catch(() => {}));
    motion.addEventListener("change", mount);
    return () => {
      closed = true;
      cancelAnimationFrame(id);
      motion.removeEventListener("change", mount);
      dispose?.();
    };
  }, []);
  return <canvas className="world" ref={ref} aria-hidden="true" />;
}
