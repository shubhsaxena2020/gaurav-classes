"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

/** Counts a whole number up from 0 once, on first paint in the browser. The server HTML already holds the final value (no-JS safe). */
export function CountUp({ value, format, inr }: { value: number; format?: (n: number) => string; /** Whole rupees, shown as ₹ with Indian digit grouping. A flag instead of a function so a server component can pass it. */ inr?: boolean }) {
  const ref = React.useRef<HTMLSpanElement>(null);
  const fmt = format ?? (inr ? (n: number) => `₹${n.toLocaleString("en-IN")}` : (n: number) => n.toLocaleString("en-IN"));
  React.useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches || !Number.isFinite(value) || Math.abs(value) < 2) return;
    const t0 = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / 700);
      el.textContent = fmt(Math.round(value * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      el.textContent = fmt(value);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <span ref={ref} suppressHydrationWarning>
      {fmt(value)}
    </span>
  );
}

const hintTone = { brand: "text-muted", accent: "text-muted", ok: "text-ok", bad: "text-bad" };

/** A headline number: label top-left, small muted icon top-right, the number, one context line (green good, red bad, muted otherwise). `value` may be a number (counts up) or text. */
export function StatTile({ label, value, hint, icon, tone = "brand", format, inr, className, children }: { label: string; value: number | string; hint?: string; icon?: React.ReactNode; tone?: keyof typeof hintTone; format?: (n: number) => string; inr?: boolean; className?: string; children?: React.ReactNode }) {
  return (
    <div className={cn("lift rounded-xl border border-line bg-surface p-3.5 shadow-card sm:p-5", className)}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-[13px] font-semibold text-muted">{label}</p>
        {icon && <span className="hidden shrink-0 text-muted sm:block [&>svg]:size-4">{icon}</span>}
      </div>
      <p className="mt-2 font-display text-[clamp(1.25rem,6vw,2rem)] leading-tight font-bold tracking-tight tabular-nums sm:text-3xl">{typeof value === "number" ? <CountUp value={value} format={format} inr={inr} /> : value}</p>
      {hint && <p className={cn("mt-1 text-xs leading-snug sm:text-[13px]", hintTone[tone])}>{hint}</p>}
      {children}
    </div>
  );
}
