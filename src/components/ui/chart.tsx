"use client";

/**
 * Chart wrapper in the shadcn/ui "chart" pattern (https://ui.shadcn.com/charts, MIT): a ChartContainer that turns a config of
 * { key: { label, color } } into CSS variables (--color-<key>) and wraps Recharts' ResponsiveContainer, plus a tooltip and a legend that read the
 * same config. Adapted to this app's tokens: colours default to --chart-1..5 (see globals.css) and text uses --muted / --foreground.
 */
import * as React from "react";
import * as RechartsPrimitive from "recharts";
import { cn } from "@/lib/utils";

export type ChartConfig = Record<string, { label?: React.ReactNode; color?: string }>;

const ChartContext = React.createContext<{ config: ChartConfig } | null>(null);
export function useChart() {
  const c = React.useContext(ChartContext);
  if (!c) throw new Error("useChart must be used inside <ChartContainer>");
  return c;
}

export function ChartContainer({ id, className, children, config, label, ...props }: Omit<React.ComponentProps<"div">, "children"> & { config: ChartConfig; /** Accessible name of the whole chart. */ label: string; children: React.ComponentProps<typeof RechartsPrimitive.ResponsiveContainer>["children"] }) {
  const uid = React.useId().replace(/:/g, "");
  const chartId = `chart-${id ?? uid}`;
  const style = Object.fromEntries(Object.entries(config).filter(([, v]) => v.color).map(([k, v]) => [`--color-${k}`, v.color])) as React.CSSProperties;
  return (
    <ChartContext.Provider value={{ config }}>
      <div
        data-chart={chartId}
        role="img"
        aria-label={label}
        style={style}
        className={cn(
          "flex aspect-video w-full justify-center text-xs [&_.recharts-cartesian-axis-tick_text]:fill-muted [&_.recharts-cartesian-grid_line]:stroke-line [&_.recharts-curve.recharts-tooltip-cursor]:stroke-line [&_.recharts-dot[stroke='#fff']]:stroke-transparent [&_.recharts-layer]:outline-hidden [&_.recharts-rectangle.recharts-tooltip-cursor]:fill-brand-tint/60 [&_.recharts-sector]:outline-hidden [&_.recharts-surface]:outline-hidden",
          className,
        )}
        {...props}
      >
        <RechartsPrimitive.ResponsiveContainer>{children}</RechartsPrimitive.ResponsiveContainer>
      </div>
    </ChartContext.Provider>
  );
}

export const ChartTooltip = RechartsPrimitive.Tooltip;
export const ChartLegend = RechartsPrimitive.Legend;

type Item = { dataKey?: string | number; name?: string | number; value?: unknown; color?: string; payload?: Record<string, unknown>; fill?: string };

export function ChartTooltipContent({ active, payload, label, className, formatter, labelFormatter }: { active?: boolean; payload?: Item[]; label?: React.ReactNode; className?: string; formatter?: (value: number, key: string, item: Item) => React.ReactNode; labelFormatter?: (label: React.ReactNode, payload: Item[]) => React.ReactNode }) {
  const { config } = useChart();
  if (!active || !payload?.length) return null;
  const head = labelFormatter ? labelFormatter(label, payload) : label;
  return (
    <div className={cn("grid min-w-32 gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-pop", className)}>
      {head != null && head !== "" && <p className="font-semibold text-foreground">{head}</p>}
      <div className="grid gap-1">
        {payload.map((item, i) => {
          const key = String(item.dataKey ?? item.name ?? i);
          const cfg = config[key];
          const v = typeof item.value === "number" ? item.value : Number(item.value);
          return (
            <div key={key} className="flex items-center gap-2">
              <span aria-hidden className="size-2.5 shrink-0 rounded-[3px]" style={{ background: item.color ?? item.fill ?? `var(--color-${key})` }} />
              <span className="text-muted">{cfg?.label ?? item.name}</span>
              <span className="tabular ml-auto pl-3 font-bold text-foreground">{formatter ? formatter(v, key, item) : Number.isFinite(v) ? v.toLocaleString("en-IN") : "-"}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ChartLegendContent({ payload, className }: { payload?: { dataKey?: string | number; value?: string; color?: string }[]; className?: string }) {
  const { config } = useChart();
  if (!payload?.length) return null;
  return (
    <div className={cn("flex flex-wrap items-center justify-center gap-4 pt-2", className)}>
      {payload.map((item) => {
        const key = String(item.dataKey ?? item.value);
        return (
          <div key={key} className="flex items-center gap-1.5 text-xs text-muted">
            <span aria-hidden className="size-2.5 rounded-[3px]" style={{ background: item.color ?? `var(--color-${key})` }} />
            {config[key]?.label ?? item.value}
          </div>
        );
      })}
    </div>
  );
}
