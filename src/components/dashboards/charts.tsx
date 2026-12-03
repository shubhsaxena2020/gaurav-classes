import { cn } from "@/lib/utils";

type Pt = { day: string; value: number | null };

const dayLabel = (iso: string) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));

/**
 * A light area/line chart in plain SVG (no chart library, no client JavaScript). Gaps (null) break the line. The line draws itself in once and
 * every point carries a native tooltip (<title>). `domain` fixes the y range (attendance: 0 to 100); otherwise it is 0 to the largest value.
 */
export function TrendChart({ points, label, format, domain, color = "var(--brand)", height = 132, className }: { points: Pt[]; label: string; format: (v: number) => string; domain?: [number, number]; color?: string; height?: number; className?: string }) {
  const W = 600;
  const H = height;
  const pad = { l: 4, r: 4, t: 10, b: 6 };
  const vals = points.flatMap((p) => (p.value === null ? [] : [p.value]));
  if (!vals.length) {
    return (
      <p role="img" aria-label={label} className={cn("grid place-items-center rounded-xl border border-dashed border-line text-sm text-muted", className)} style={{ height }}>
        No data in this period yet.
      </p>
    );
  }
  const [lo, hi] = domain ?? [0, Math.max(...vals, 1)];
  const span = hi - lo || 1;
  const x = (i: number) => pad.l + (points.length === 1 ? (W - pad.l - pad.r) / 2 : (i * (W - pad.l - pad.r)) / (points.length - 1));
  const y = (v: number) => pad.t + (1 - (v - lo) / span) * (H - pad.t - pad.b);
  // Runs of consecutive non-null points, each drawn as its own line so a day with no data is a visible gap.
  const runs: { i: number; v: number }[][] = [];
  points.forEach((p, i) => {
    if (p.value === null) return;
    const last = runs[runs.length - 1];
    if (last && last[last.length - 1].i === i - 1) last.push({ i, v: p.value });
    else runs.push([{ i, v: p.value }]);
  });
  const line = (r: { i: number; v: number }[]) => r.map((p, k) => `${k ? "L" : "M"}${x(p.i).toFixed(1)} ${y(p.v).toFixed(1)}`).join(" ");
  const area = (r: { i: number; v: number }[]) => `${line(r)} L${x(r[r.length - 1].i).toFixed(1)} ${H - pad.b} L${x(r[0].i).toFixed(1)} ${H - pad.b} Z`;
  const peak = points.reduce((best, p, i) => (p.value !== null && (best < 0 || p.value > (points[best].value ?? -1)) ? i : best), -1);
  const id = `g${label.length}${points.length}${Math.round(vals[0])}`;
  return (
    <figure className={cn("m-0", className)}>
      <svg role="img" aria-label={`${label}. Highest ${format(points[peak].value ?? 0)} on ${dayLabel(points[peak].day)}.`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block w-full overflow-visible" style={{ height }}>
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.28" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={pad.l} x2={W - pad.r} y1={pad.t + f * (H - pad.t - pad.b)} y2={pad.t + f * (H - pad.t - pad.b)} stroke="var(--line)" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeDasharray="3 4" />
        ))}
        {runs.map((r, k) => (
          <g key={k}>
            {r.length > 1 && <path d={area(r)} fill={`url(#${id})`} />}
            <path d={line(r)} fill="none" stroke={color} strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" pathLength={100} strokeDasharray={100} style={{ animation: "gc-draw 900ms var(--ease-out)", ["--len" as string]: 100 }} />
          </g>
        ))}
        {points.map((p, i) =>
          p.value === null ? null : (
            <circle key={p.day} cx={x(i)} cy={y(p.value)} r={i === peak ? 4 : 7} fill={i === peak ? color : "transparent"} stroke={i === peak ? "var(--surface)" : "none"} strokeWidth="2" vectorEffect="non-scaling-stroke">
              <title>{`${dayLabel(p.day)}: ${format(p.value)}`}</title>
            </circle>
          ),
        )}
      </svg>
      <figcaption className="mt-1 flex justify-between text-[11px] font-medium text-muted">
        <span>{dayLabel(points[0].day)}</span>
        <span>{dayLabel(points[Math.floor(points.length / 2)].day)}</span>
        <span>{dayLabel(points[points.length - 1].day)}</span>
      </figcaption>
    </figure>
  );
}

/** A thin horizontal bar relative to the largest value in a row of peers: the branch comparison. */
export function CompareBar({ value, max, tone = "brand", label }: { value: number; max: number; tone?: "brand" | "ok" | "warn" | "bad"; label: string }) {
  const color = { brand: "bg-brand", ok: "bg-ok", warn: "bg-warn", bad: "bg-bad" }[tone];
  return (
    <div role="img" aria-label={label} className="h-1.5 w-full overflow-hidden rounded-full bg-line">
      <div className={cn("h-full origin-left rounded-full", color)} style={{ width: `${max > 0 ? Math.max(value > 0 ? 3 : 0, Math.min(100, (value / max) * 100)) : 0}%`, animation: "gc-grow 700ms var(--ease-out) both" }} />
    </div>
  );
}
