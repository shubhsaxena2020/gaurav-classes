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

const tones = { brand: "bg-brand-tint text-brand", accent: "bg-warn-tint text-warn", ok: "bg-ok-tint text-ok", bad: "bg-bad-tint text-bad" };

/** A headline number with a label. `value` may be a number (counts up) or already-formatted text (shown as is). */
export function StatTile({ label, value, hint, icon, tone = "brand", format, inr, className, children }: { label: string; value: number | string; hint?: string; icon?: React.ReactNode; tone?: keyof typeof tones; format?: (n: number) => string; inr?: boolean; className?: string; children?: React.ReactNode }) {
  return (
    <div className={cn("lift rounded-2xl border border-line bg-surface p-4 shadow-card lg:p-3", className)}>
      <div className="flex items-center gap-2">
        {icon && <span className={cn("grid size-8 place-items-center rounded-lg", tones[tone])}>{icon}</span>}
        <p className="text-sm font-semibold text-muted">{label}</p>
      </div>
      <p className="tabular mt-1.5 font-[family-name:var(--font-display)] text-3xl lg:text-2xl font-bold tracking-tight text-foreground">{typeof value === "number" ? <CountUp value={value} format={format} inr={inr} /> : value}</p>
      {hint && <p className="mt-0.5 text-xs text-muted">{hint}</p>}
      {children}
    </div>
  );
}
