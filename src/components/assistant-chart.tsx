"use client";

import { useEffect, useRef, useState } from "react";
import { ChartNoAxesColumn, Table2 } from "lucide-react";
import type { ChartCard } from "@/server/ai/agent/events";
import { DataTable } from "./assistant-markdown";

export const chartPalette = ["#c62828", "#2655a6", "#00746d", "#925500", "#7542a3", "#455569"];
export const darkChartPalette = ["#ff8787", "#83b4ff", "#58d6c6", "#ffc56f", "#cc9fff", "#c0ccdc"];
const colour = (index: number) => {
  const i = index % chartPalette.length;
  return `light-dark(${chartPalette[i]}, ${darkChartPalette[i]})`;
};
const number = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const compact = new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 });
const month = new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" });

function axisLabel(label: string, limit: number) {
  const date = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(label);
  if (date) {
    const name = month.format(new Date(Date.UTC(+date[1], +date[2] - 1, 1)));
    return date[3] ? Number(date[3]) + " " + name : name + " " + date[1].slice(2);
  }
  return label.length > limit ? label.slice(0, limit - 1) + "…" : label;
}

function value(chart: ChartCard, n: number, short = false) {
  const digits = (short && Math.abs(n) >= 10000 ? compact : number).format(n);
  return chart.unit === "rupees" ? "₹" + digits : chart.unit === "percent" ? digits + "%" : digits;
}

export function chartRows(chart: ChartCard) {
  return chart.labels.map((label, i) => [label, ...chart.series.map(s => s.values[i] ?? 0)]);
}

function Donut({ chart }: { chart: ChartCard }) {
  const [series, setSeries] = useState(0);
  const [picked, pick] = useState<number | null>(null);
  const data = chart.series[series] ?? chart.series[0];
  const values = chart.labels.map((_, i) => Math.max(0, data.values[i] ?? 0));
  const sum = values.reduce((a, b) => a + b, 0);
  const offsets = [0];
  for (const n of values) offsets.push(offsets[offsets.length - 1] + (sum ? n / sum * 100 : 0));
  return <>
    {chart.series.length > 1 && <select className="mb-2 max-w-full rounded-lg border border-line bg-surface p-2 text-sm" aria-label="Series" value={series} onChange={e => { setSeries(Number(e.target.value)); pick(null); }}>
      {chart.series.map((s, i) => <option key={i} value={i}>{s.name}</option>)}
    </select>}
    <div className="flex flex-wrap items-center justify-center gap-4 rounded-xl bg-surface p-3 text-foreground [&_text]:fill-current">
      <svg viewBox="0 0 180 180" className="size-44 shrink-0" role="img" aria-label={chart.title + " · " + data.name}>
        <circle cx="90" cy="90" r="70" stroke="var(--line)" strokeWidth="22" fill="none" />
        {values.map((n, i) => {
          const length = sum ? n / sum * 100 : 0;
          const offset = offsets[i];
          return n > 0 && <circle key={i} cx="90" cy="90" r="70" pathLength="100" transform="rotate(-90 90 90)" fill="none"
            stroke={colour(i)} strokeWidth={picked === i ? 30 : 24} strokeDasharray={length + " " + (100 - length)} strokeDashoffset={-offset}
            className="cursor-pointer" onPointerEnter={() => pick(i)} onClick={() => pick(i)}>
            <title>{chart.labels[i]} · {value(chart, n)}</title>
          </circle>;
        })}
        <text x="90" y="87" textAnchor="middle" fontSize="17" fontWeight="700">{value(chart, picked === null ? sum : values[picked] ?? 0, true)}</text>
        <text x="90" y="107" textAnchor="middle" fontSize="13">{picked === null ? "Total" : (sum ? number.format(100 * values[picked] / sum) : 0) + "%"}</text>
      </svg>
      <div className="min-w-0 flex-1 basis-44">
        {chart.labels.map((label, i) => <button key={i} type="button" aria-pressed={picked === i} onFocus={() => pick(i)} onPointerEnter={() => pick(i)} onClick={() => pick(i)}
          className="flex min-h-10 w-full items-center gap-2 rounded-lg px-2 text-left text-sm aria-pressed:bg-surface-2">
          <span className="size-3 shrink-0 rounded-sm" style={{ background: colour(i) }} /><span className="min-w-0 break-words">{axisLabel(label, 45)}</span>
          <strong className="tabular ml-auto">{value(chart, values[i])}</strong>
        </button>)}
      </div>
    </div>
  </>;
}

function HorizontalBars({chart}:{chart:ChartCard}) {
  const {labels,series}=chart;
  const points=series.flatMap(s=>s.values);
  const min=Math.min(0,...points), max=Math.max(0,...points);
  const position=(n:number)=>100*(n-min)/(max-min||1);
  return <div role="group" aria-label={chart.title} className="space-y-3 rounded-xl bg-surface p-3 text-sm">
    {labels.map((label,i)=><div key={i} className="min-w-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <strong className="min-w-0 break-words">{label}</strong>
        {series.length===1 && <span className="tabular">{value(chart,points[i])}</span>}
      </div>
      {series.map((s,j)=>{
        const n=s.values[i];
        return <div key={j}>
          {series.length>1 && <div className="tabular flex justify-between gap-2 text-xs">{s.name}<span>{value(chart,n)}</span></div>}
          <div aria-hidden className="relative mt-1 h-2 rounded-sm bg-black/5 dark:bg-white/10">
            <div className="absolute h-full rounded-sm" style={{left:position(Math.min(n,0))+"%",
              width:Math.abs(position(n)-position(0))+"%",background:colour(j)}}/>
            {min<0 && <div className="absolute h-full border-l" style={{left:position(0)+"%"}}/>}
          </div>
        </div>;
      })}
    </div>)}
  </div>;
}

function Plot({ chart }: { chart: ChartCard }) {
  const { labels, series, kind } = chart;
  const [selection, select] = useState<number | null>(null);
  const active = Math.min(selection ?? labels.length - 1, labels.length - 1);
  const stacked = kind === "stacked";
  const line = kind === "line";
  const groups = labels.map((_, i) => series.map(s => s.values[i] ?? 0));
  const extent = stacked ? groups.flatMap(row => [
    row.reduce((a, b) => a + Math.min(b, 0), 0), row.reduce((a, b) => a + Math.max(b, 0), 0),
  ]) : groups.flat();
  const low = Math.min(0, ...extent);
  const high = Math.max(0, ...extent) || (low === 0 ? 1 : 0);
  const frame = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(300);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setAvailable(Math.floor(entry.contentRect.width)));
    observer.observe(frame.current!);
    return () => observer.disconnect();
  }, []);
  const middle = (high + low) / 2;
  const ticks = [...new Set([high, low < 0 && high > 0 ? 0 : chart.unit === "count" ? Math.round(middle) : middle, low])];
  const gutter = Math.max(...ticks.map(t => value(chart, t, true).length)) * 7 + 10;
  const spacing = chart.unit === "rupees" && (line || Math.max(high, -low) >= 10000) ? 74 : 62;
  const width = Math.max(available, line ? spacing + labels.length * 9 : labels.length * (stacked ? spacing : Math.max(spacing, series.length * 22)));
  const margin = line && width / labels.length < spacing ? spacing / 2 : 0;
  const step = (width - margin * 2) / labels.length;
  const interval = Math.ceil(spacing / step);
  const x = (i: number) => margin + (i + 0.5) * step;
  const y = (n: number) => 185 - (n - low) / (high - low) * 155;
  const bar = Math.min(44, step * 0.7 / (stacked ? 1 : series.length));
  const description = (i: number) => [labels[i], ...series.map((s, j) => s.name + " " + value(chart, groups[i][j]))].join(", ");

  return <div className="rounded-xl bg-surface px-2 py-3 text-foreground [&_text]:fill-current">
    <div className="tabular flex flex-wrap items-baseline gap-x-4 gap-y-1 px-2 text-sm" aria-live="polite">
      <strong className="break-words">{axisLabel(labels[active], 60)}</strong>
      {series.map((s, j) => <span key={j}><span className="mr-1.5 inline-block size-2.5 rounded-sm" style={{ background: colour(j) }} />
        {s.name} <strong>{value(chart, groups[active][j])}</strong></span>)}
    </div>
    <div className="flex items-start">
    <svg width={gutter} height="224" className="shrink-0" aria-hidden>
      {ticks.map((tick, i) => <text key={i} x={gutter - 5} y={y(tick) + 4} textAnchor="end" fontSize="11">{value(chart, tick, true)}</text>)}
    </svg>
    <div ref={frame} className="min-w-0 flex-1 overflow-x-auto print:overflow-visible">
      <svg role="group" aria-label={chart.title} className="block h-[224px] w-full print:h-auto print:min-w-0!" style={{ minWidth: width }} viewBox={"0 0 " + width + " 224"} preserveAspectRatio="none">
        {ticks.map(k => <line key={k} x1="0" x2={width} y1={y(k)} y2={y(k)} stroke="var(--line)" strokeDasharray="4 4" />)}
        <line x1="0" x2={width} y1={y(0)} y2={y(0)} stroke="var(--muted)" />
        {line && series.map((s, j) => <polyline key={j} fill="none" stroke={colour(j)} strokeWidth="2.5" strokeLinejoin="round"
          points={groups.map((row, i) => x(i) + "," + y(row[j])).join(" ")} />)}
        {groups.map((row, i) => {
          let pos = 0, neg = 0;
          const label = labels[i];
          const limit = Math.floor(step * interval / 7);
          const top = stacked ? row.reduce((a, b) => a + b, 0) : row[0];
          const peak = top !== 0 && groups.slice(Math.max(0, i - interval + 1), i + interval)
            .every(other => other === row || Math.abs(other[0]) < Math.abs(top));
          const showValue = (interval === 1 || active === i || (peak && Math.abs(active - i) >= interval)) &&
            !(stacked && row.some(n => n < 0) && row.some(n => n > 0));
          return <g key={i} tabIndex={0} role="button" aria-label={description(i)} aria-pressed={i === active} className="cursor-pointer"
            onPointerEnter={() => select(i)} onClick={() => select(i)} onFocus={() => select(i)}
            onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(i); } }}>
            <title>{description(i)}</title>
            <rect x={margin + i * step} y="3" width={step} height="219" fill="currentColor" opacity={active === i ? 0.055 : 0} rx="6" />
            {row.map((n, j) => {
              if (line) return <circle key={j} cx={x(i)} cy={y(n)} r={active === i ? 5 : 3.5} stroke="var(--surface)" strokeWidth="1.5" fill={colour(j)} />;
              const from = stacked ? (n < 0 ? neg : pos) : 0;
              if (n < 0) neg += n; else pos += n;
              const left = x(i) + bar * (stacked ? -0.5 : j - series.length / 2);
              return <rect key={j} x={left + 1} y={Math.min(y(from), y(from + n))} width={bar - 2} height={Math.abs(y(from) - y(from + n))} rx={stacked ? 1 : 3} fill={colour(j)} />;
            })}
            {(series.length === 1 || stacked) && showValue &&
              <text x={x(i)} y={y(top) + (top < 0 ? 15 : -10)} textAnchor="middle" fontSize="12" fontWeight="600" stroke="var(--surface)" strokeWidth="3" paintOrder="stroke">{value(chart, top, true)}</text>}
            {i % interval === 0 && <text x={x(i)} y="217" fontSize="12" textAnchor="middle">{axisLabel(label, limit)}</text>}
          </g>;
        })}
      </svg>
    </div>
    </div>
  </div>;
}

export function Chart({ chart }: { chart: ChartCard }) {
  const [table, setTable] = useState(false);
  const horizontal=chart.kind==="bar" && (chart.labels.length>5 || chart.labels.some(l=>l.length>10));
  const unit = chart.unit === "rupees" ? "₹" : chart.unit === "percent" ? "%" : "Count";
  return <figure data-testid="assistant-chart" className="min-w-0 space-y-2">
    <div className="flex items-center justify-between gap-2">
      <figcaption className="font-bold">{chart.title} <span className="text-sm font-normal text-muted">· {unit}</span></figcaption>
      <button className="no-print flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-brand hover:bg-brand-tint" onClick={() => setTable(!table)} type="button">
        {table ? <ChartNoAxesColumn size={16} aria-hidden /> : <Table2 size={16} aria-hidden />}{table ? "Chart" : "Table"}
      </button>
    </div>
    {!chart.labels.length || !chart.series.length ? <p className="text-sm text-muted">No figures for this period.</p>
      : table ? <DataTable label={chart.title} columns={["Period or group", ...chart.series.map(s => s.name)]} rows={chartRows(chart).map(([label, ...row]) => [String(label), ...row.map(n => value(chart, Number(n)))])} />
      : horizontal ? <HorizontalBars chart={chart}/> : chart.kind === "donut" ? <Donut chart={chart} /> : <Plot chart={chart} />}
    {chart.note && <p className="text-sm text-muted">{chart.note}</p>}
  </figure>;
}
