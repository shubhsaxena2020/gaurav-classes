import Link from "@/components/ui/link";
import { getDb } from "@/db";
import { formatINR } from "@/lib/money";
import { dashboardDues, headline, type DashCtx } from "./context";
import { dailySeries, admissionsByMonth, attendanceSeries, batchFill, collectionsSeries, duesAgeing, RANGES, scoreDistribution, type Range } from "@/server/analytics";
import type { Scope } from "@/server/scope";
import { cn } from "@/lib/utils";
import { DashCard } from "./parts";
import { AdmissionsChart, AgeingChart, AttendanceChart, CollectionsChart, FillChart, ScoreChart } from "./analytics-lazy";

const RANGE_LABEL: Record<Range, string> = { 7: "7 days", 30: "30 days", 90: "90 days", 365: "12 months" };

/** 7 / 30 / 90 / 365 day picker: plain links (`?range=`), so it works without scripts and the choice is a shareable URL. */
export function RangePicker({ path, range, keep = {} }: { path: string; range: Range; keep?: Record<string, string | undefined> }) {
  const href = (r: Range) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(keep)) if (v) sp.set(k, v);
    sp.set("range", String(r));
    return `${path}?${sp.toString()}`;
  };
  return (
    <nav aria-label="Chart period" className="flex shrink-0 gap-1 whitespace-nowrap rounded-lg border border-line bg-surface p-0.5" data-testid="range-picker">
      {RANGES.map((r) => (
        <Link key={r} href={href(r)} replace aria-current={r === range ? "true" : undefined} className={cn("inline-flex min-h-10 items-center rounded-md px-2 py-2 text-xs sm:px-2.5 font-semibold md:min-h-0", r === range ? "bg-brand text-brand-fg" : "text-muted hover:bg-brand-tint hover:text-brand")}>
          {RANGE_LABEL[r]}
        </Link>
      ))}
    </nav>
  );
}

const CollectionsCard = ({ coll, total, range, tall }: { coll: Awaited<ReturnType<typeof collectionsSeries>>; total: number; range: Range; tall?: boolean }) => (
  <DashCard title={`Collections, ${coll.granularity === "month" ? "by month" : "by day"}`} href="/reports" linkLabel="Reports" testId="trend-collections">
    {tall && <div className="mb-3 flex"><RangePicker path="/dashboard" range={range} /></div>}
    <p className="t-kpi -mt-1 mb-1">
      {formatINR(Math.round(total * 100))} <span className="text-[13px] font-normal text-muted">net, last {RANGE_LABEL[range]}</span>
    </p>
    <CollectionsChart points={coll.points} granularity={coll.granularity} tall={tall} />
  </DashCard>
);

const AttendanceCard = ({ att, range }: { att: Awaited<ReturnType<typeof attendanceSeries>>; range: Range }) => {
  const vals = att.points.flatMap((p) => (p.value === null ? [] : [p.value]));
  const avg = vals.length ? Math.round((vals.reduce((a, v) => a + v, 0) / vals.length) * 10) / 10 : null;
  return (
    <DashCard title="Attendance" href="/attendance" linkLabel="Attendance" testId="trend-attendance">
      <p className="t-kpi -mt-1 mb-1">
        {avg === null ? "-" : `${avg}%`} <span className="text-[13px] font-normal text-muted">average, last {RANGE_LABEL[range]}</span>
      </p>
      <AttendanceChart points={att.points} />
    </DashCard>
  );
};

/** The two headline charts side by side (the Reports page). */
export async function AnalyticsTop({ scope, range }: { scope: Scope; range: Range }) {
  const db = await getDb();
  const [coll, att] = await Promise.all([collectionsSeries(db, scope, { range }), attendanceSeries(db, scope, { range })]);
  const total = coll.points.reduce((a, p) => a + (p.value ?? 0), 0);
  return (
    <section aria-label="Trends" className="grid gap-3 lg:grid-cols-2">
      <CollectionsCard coll={coll} total={total} range={range} />
      <AttendanceCard att={att} range={range} />
    </section>
  );
}

/** The dashboard's one main chart: collections, full width, with axes and gridlines. */
export async function AnalyticsMain({ ctx, range }: { ctx: DashCtx; range: Range }) {
  const db = await getDb();
  const coll = range<=30 ? dailySeries((await headline(ctx,db)).daily.slice(-range))
    : await collectionsSeries(db,ctx.scope,{ range,today:ctx.today });
  return (
    <section aria-label="Collections trend" className="min-w-0 [&>div]:h-full">
      <CollectionsCard coll={coll} total={coll.points.reduce((a, p) => a + (p.value ?? 0), 0)} range={range} tall />
    </section>
  );
}

/** The other five charts, for the collapsed "More charts" section of the dashboard: attendance, dues ageing, admissions, batch fill, scores. */
export async function AnalyticsRest({ ctx, range }: { ctx: DashCtx; range: Range }) {
  const att = await attendanceSeries(await getDb(), ctx.scope, { range, today:ctx.today });
  return (
    <>
      <section aria-label="Attendance trend">
        <AttendanceCard att={att} range={range} />
      </section>
      <AnalyticsMore scope={ctx.scope} range={range} ctx={ctx} />
    </>
  );
}

/** The four supporting charts: dues ageing, admissions, batch fill rate, test score distribution. */
export async function AnalyticsMore({ scope, range, ctx }: { scope: Scope; range: Range; ctx?: DashCtx }) {
  const db = await getDb();
  const [ageing, adm, fill, bands] = await Promise.all([
    ctx ? dashboardDues(ctx,db).then(d=>d.ageing) : duesAgeing(db,scope),
    admissionsByMonth(db, scope,{today:ctx?.today}), batchFill(db, scope), scoreDistribution(db, scope, { range,today:ctx?.today }),
  ]);
  return (
    <section aria-label="More analytics" className="grid gap-3 lg:grid-cols-2" data-testid="analytics-more">
      <DashCard title="Dues ageing" href="/fees/dues" linkLabel="All dues" testId="chart-card-ageing">
        <AgeingChart buckets={ageing.map((b) => ({ key: b.key, label: b.label, rupees: b.paise / 100, students: b.students }))} />
      </DashCard>
      <DashCard title="Admissions by month" href="/students" linkLabel="Students" testId="chart-card-admissions">
        <AdmissionsChart points={adm} />
      </DashCard>
      <DashCard title="Batch fill rate" href="/batches" linkLabel="Batches" testId="chart-card-fill">
        <FillChart rows={fill} />
      </DashCard>
      <DashCard title={`Test scores, tests closed in the last ${RANGE_LABEL[range]}`} href="/reports?r=tests" linkLabel="Test report" testId="chart-card-scores">
        <ScoreChart bands={bands} />
      </DashCard>
    </section>
  );
}
