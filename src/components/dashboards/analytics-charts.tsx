"use client";

/** The Recharts charts (client side, loaded lazily through analytics-lazy.tsx). Each takes plain, already-aggregated data from src/server/analytics.ts. */
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, LineChart, ReferenceDot, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";

const inr = (v: number) => `₹${Math.round(v).toLocaleString("en-IN")}`;
const inrShort = (v: number) => (v >= 10000000 ? `₹${(v / 10000000).toFixed(1)}Cr` : v >= 100000 ? `₹${(v / 100000).toFixed(1)}L` : v >= 1000 ? `₹${Math.round(v / 1000)}k` : `₹${Math.round(v)}`);
const H = "h-[11.5rem] w-full lg:h-[10.5rem]";
const tick = { fontSize: 11 };

function Empty({ text, height = H }: { text: string; height?: string }) {
  return <p className={`grid ${height} place-items-center rounded-xl border border-dashed border-line text-sm text-muted`}>{text}</p>;
}

type P = { key: string; label: string; value: number | null };
export function CollectionsChart({ points, granularity, tall }: { points: P[]; granularity: "day" | "month"; tall?: boolean }) {
  const h = tall ? "h-[12.5rem] w-full lg:h-[13.5rem]" : H;
  if (!points.some((p) => (p.value ?? 0) !== 0)) return <Empty text="No collections in this period yet." height={h.split(" ")[0]} />;
  const last = points[points.length - 1];
  const config = { value: { label: "Collected", color: "var(--chart-1)" } } satisfies ChartConfig;
  const common = { data: points, margin: { left: 0, right: 8, top: 6, bottom: 0 } };
  const axes = (
    <>
      <CartesianGrid vertical={false} strokeDasharray="3 4" />
      <XAxis dataKey="label" tickLine={false} axisLine={false} tick={tick} minTickGap={24} />
      <YAxis tickLine={false} axisLine={false} tick={tick} width={44} tickFormatter={inrShort} />
      <ChartTooltip content={<ChartTooltipContent formatter={(v) => inr(v)} />} />
    </>
  );
  return (
    <ChartContainer config={config} label={`Collections per ${granularity}`} className={h} data-testid="chart-collections">
      {granularity === "month" ? (
        <BarChart {...common}>
          {axes}
          <Bar dataKey="value" fill="var(--color-value)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
        </BarChart>
      ) : (
        <AreaChart {...common}>
          {axes}
          <Area dataKey="value" type="monotone" stroke="var(--color-value)" strokeWidth={2} fill="var(--color-value)" fillOpacity={0.1} dot={false} isAnimationActive={false} />
          {last && last.value !== null && <ReferenceDot x={last.label} y={last.value} r={4} fill="var(--chart-1)" stroke="var(--surface)" strokeWidth={2} ifOverflow="visible" />}
        </AreaChart>
      )}
    </ChartContainer>
  );
}

export function AttendanceChart({ points }: { points: P[] }) {
  if (!points.some((p) => p.value !== null)) return <Empty text="No attendance saved in this period yet." />;
  const config = { value: { label: "Attendance", color: "var(--chart-2)" } } satisfies ChartConfig;
  const vals = points.flatMap((p) => (p.value === null ? [] : [p.value]));
  const lo = Math.max(0, Math.floor((Math.min(...vals, 75) - 5) / 10) * 10);
  return (
    <ChartContainer config={config} label="Attendance percentage over time" className={H} data-testid="chart-attendance">
      <LineChart data={points} margin={{ left: 0, right: 8, top: 6, bottom: 0 }}>
        <CartesianGrid vertical={false} strokeDasharray="3 4" />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tick={tick} minTickGap={24} />
        <YAxis tickLine={false} axisLine={false} tick={tick} width={36} domain={[lo, 100]} tickFormatter={(v) => `${v}%`} />
        <ReferenceLine y={75} stroke="var(--chart-1)" strokeDasharray="4 4" label={{ value: "75% rule", position: "insideBottomRight", fontSize: 10, fill: "var(--muted)" }} />
        <ChartTooltip content={<ChartTooltipContent formatter={(v) => `${v}%`} />} />
        <Line dataKey="value" type="monotone" stroke="var(--color-value)" strokeWidth={2} dot={points.length <= 31 ? { r: 2 } : false} connectNulls isAnimationActive={false} />
      </LineChart>
    </ChartContainer>
  );
}

export function AgeingChart({ buckets }: { buckets: { key: string; label: string; rupees: number; students: number }[] }) {
  if (!buckets.some((b) => b.rupees > 0)) return <Empty text="No outstanding fees. Nice." />;
  const config = { rupees: { label: "Outstanding", color: "var(--chart-1)" } } satisfies ChartConfig;
  const fills = ["var(--chart-4)", "var(--chart-3)", "var(--chart-1)", "var(--chart-1)", "var(--chart-5)"];
  return (
    <ChartContainer config={config} label="Outstanding fees by how many days overdue" className={H} data-testid="chart-ageing">
      <BarChart data={buckets} margin={{ left: 0, right: 8, top: 6, bottom: 0 }}>
        <CartesianGrid vertical={false} strokeDasharray="3 4" />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tick={tick} interval={0} />
        <YAxis tickLine={false} axisLine={false} tick={tick} width={44} tickFormatter={inrShort} />
        <ChartTooltip content={<ChartTooltipContent formatter={(v, _k, item) => `${inr(v)} · ${(item.payload as { students?: number } | undefined)?.students ?? 0} students`} />} />
        <Bar dataKey="rupees" radius={[4, 4, 0, 0]} isAnimationActive={false}>
          {buckets.map((b, i) => (
            <Cell key={b.key} fill={fills[i]} />
          ))}
        </Bar>
      </BarChart>
    </ChartContainer>
  );
}

export function AdmissionsChart({ points }: { points: { key: string; label: string; students: number; enrolments: number }[] }) {
  if (!points.some((p) => p.students || p.enrolments)) return <Empty text="No admissions in the last 12 months." />;
  const config = { students: { label: "New students", color: "var(--chart-1)" }, enrolments: { label: "Enrolments", color: "var(--chart-2)" } } satisfies ChartConfig;
  return (
    <ChartContainer config={config} label="New students and enrolments by month" className={H} data-testid="chart-admissions">
      <BarChart data={points} margin={{ left: 0, right: 8, top: 6, bottom: 0 }}>
        <CartesianGrid vertical={false} strokeDasharray="3 4" />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tick={tick} minTickGap={12} />
        <YAxis tickLine={false} axisLine={false} tick={tick} width={28} allowDecimals={false} />
        <ChartTooltip content={<ChartTooltipContent />} />
        <ChartLegend content={<ChartLegendContent />} />
        <Bar dataKey="students" fill="var(--color-students)" radius={[3, 3, 0, 0]} isAnimationActive={false} />
        <Bar dataKey="enrolments" fill="var(--color-enrolments)" radius={[3, 3, 0, 0]} isAnimationActive={false} />
      </BarChart>
    </ChartContainer>
  );
}

export function FillChart({ rows }: { rows: { batchId: string; name: string; branchName: string; enrolled: number; capacity: number; percent: number }[] }) {
  if (!rows.length) return <Empty text="No active batches yet." />;
  const config = { percent: { label: "Seats filled", color: "var(--chart-1)" } } satisfies ChartConfig;
  return (
    <ChartContainer config={config} label="Batch fill rate" className="h-[11.5rem] w-full lg:h-[10.5rem]" data-testid="chart-fill">
      <BarChart data={rows} layout="vertical" margin={{ left: 0, right: 16, top: 2, bottom: 0 }}>
        <CartesianGrid horizontal={false} strokeDasharray="3 4" />
        <XAxis type="number" domain={[0, 100]} tickLine={false} axisLine={false} tick={tick} tickFormatter={(v) => `${v}%`} />
        <YAxis type="category" dataKey="name" tickLine={false} axisLine={false} tick={tick} width={96} interval={0} />
        <ChartTooltip content={<ChartTooltipContent formatter={(v, _k, item) => `${v}% (${(item.payload as { enrolled?: number; capacity?: number } | undefined)?.enrolled ?? 0} of ${(item.payload as { capacity?: number } | undefined)?.capacity ?? 0} seats)`} />} />
        <Bar dataKey="percent" radius={[0, 4, 4, 0]} isAnimationActive={false}>
          {rows.map((r) => (
            <Cell key={r.batchId} fill={r.percent >= 100 ? "var(--chart-5)" : "var(--chart-1)"} />
          ))}
        </Bar>
      </BarChart>
    </ChartContainer>
  );
}

export function ScoreChart({ bands }: { bands: { key: string; label: string; students: number }[] }) {
  if (!bands.some((b) => b.students)) return <Empty text="No test results in this period." />;
  const config = { students: { label: "Students", color: "var(--chart-2)" } } satisfies ChartConfig;
  return (
    <ChartContainer config={config} label="Test score distribution" className={H} data-testid="chart-scores">
      <BarChart data={bands} margin={{ left: 0, right: 8, top: 6, bottom: 0 }}>
        <CartesianGrid vertical={false} strokeDasharray="3 4" />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 10 }} interval={0} />
        <YAxis tickLine={false} axisLine={false} tick={tick} width={28} allowDecimals={false} />
        <ChartTooltip content={<ChartTooltipContent />} />
        <Bar dataKey="students" fill="var(--color-students)" radius={[3, 3, 0, 0]} isAnimationActive={false} />
      </BarChart>
    </ChartContainer>
  );
}
