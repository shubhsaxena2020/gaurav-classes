"use client";

import dynamic from "next/dynamic";
import { Skeleton } from "@/components/ui/skeleton";

/** Charts are loaded on demand (their own JS chunk, browser only) so Recharts never weighs on a page's first load. */
const loading = () => <Skeleton className="h-[11.5rem] rounded-xl lg:h-[10.5rem]" />;
const load = <K extends keyof typeof import("./analytics-charts")>(name: K) => dynamic(() => import("./analytics-charts").then((m) => m[name] as never), { ssr: false, loading }) as (typeof import("./analytics-charts"))[K];

export const CollectionsChart = load("CollectionsChart");
export const AttendanceChart = load("AttendanceChart");
export const AgeingChart = load("AgeingChart");
export const AdmissionsChart = load("AdmissionsChart");
export const FillChart = load("FillChart");
export const ScoreChart = load("ScoreChart");
