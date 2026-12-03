import { cn } from "@/lib/utils";

/** Circular progress (0-100). Draws itself in once; plain SVG. */
export function ProgressRing({ percent, size = 64, stroke = 7, tone = "brand", label, children, className }: { percent: number; size?: number; stroke?: number; tone?: "brand" | "ok" | "warn" | "bad"; label: string; children?: React.ReactNode; className?: string }) {
  const p = Math.max(0, Math.min(100, percent));
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const color = { brand: "var(--brand)", ok: "var(--ok)", warn: "var(--warn)", bad: "var(--bad)" }[tone];
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100} className={cn("relative inline-grid place-items-center", className)} style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - p / 100)} style={{ ["--len" as string]: c, animation: "gc-draw 900ms var(--ease-out)" }} />
      </svg>
      <span className="tabular absolute text-sm font-bold">{children ?? `${Math.round(p)}%`}</span>
    </div>
  );
}
