"use client";

import dynamic from "next/dynamic";
import { Skeleton } from "@/components/ui/skeleton";

/** Charts are loaded on demand (their own JS chunk, browser only) so Recharts never weighs on a page's first load. */
const loading = () => <Skeleton className="h-[11.5rem] rounded-xl lg:h-[10.5rem]" />;
const load = <K extends keyof typeof import("./analytics-charts")>(name: K) => dynamic(() => import("./analytics-charts").then((m) => m[name] as never), { ssr: false, loading }) as (typeof import("./analytics-charts"))[K];

// Keep the actual series visible before the interactive chart chunk arrives.
const InteractiveCollections = dynamic(() => import("./analytics-charts").then(m => m.CollectionsChart), { ssr: false });
export function CollectionsChart(props: React.ComponentProps<typeof InteractiveCollections>) {
  const values = props.points.map(p => p.value ?? 0);
  const min = Math.min(0, ...values), max = Math.max(0, ...values);
  const span = max - min || 1;
  return <div className="relative [&:has([data-chart])>.preview]:hidden [&:has(p)>.preview]:hidden">
    <InteractiveCollections {...props} />
    <div className="preview">
      <div aria-hidden className="flex items-end px-3 py-4" style={{ gap: 20 / Math.max(1, values.length) + "%", height: props.tall ? "13rem" : "11rem" }}>
        {props.points.map(({ key, label }, i) => <span key={key} title={label} className="flex-1 rounded-t-sm bg-brand"
          style={{ height: Math.abs(values[i]) * 100 / span + "%", position: "relative", bottom: (Math.min(values[i], 0) - min) * 100 / span + "%" }} />)}
      </div>
    </div>
  </div>;
}
export const AttendanceChart = load("AttendanceChart");
export const AgeingChart = load("AgeingChart");
export const AdmissionsChart = load("AdmissionsChart");
export const FillChart = load("FillChart");
export const ScoreChart = load("ScoreChart");
