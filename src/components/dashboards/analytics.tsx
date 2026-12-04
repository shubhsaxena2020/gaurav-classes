import Link from "@/components/ui/link";
import { getDb } from "@/db";
import { formatINR } from "@/lib/money";
import { admissionsByMonth, attendanceSeries, batchFill, collectionsSeries, duesAgeing, RANGES, scoreDistribution, type Range } from "@/server/analytics";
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
    <nav aria-label="Chart period" className="flex gap-1 rounded-lg border border-line bg-surface p-0.5" data-testid="range-picker">
      {RANGES.map((r) => (
        <Link key={r} href={href(r)} replace aria-current={r === range ? "true" : undefined} className={cn("rounded-md px-2.5 py-1 text-xs font-semibold", r === range ? "bg-brand text-brand-fg" : "text-muted hover:bg-brand-tint hover:text-brand")}>
          {RANGE_LABEL[r]}
        </Link>
      ))}
    </nav>
  );
}

/** The two headline charts: collections trend and attendance trend. */
export async function AnalyticsTop({ scope, range }: { scope: Scope; range: Range }) {
  const db = await getDb();
  const [coll, att] = await Promise.all([collectionsSeries(db, scope, { range }), attendanceSeries(db, scope, { range })]);
  const total = coll.points.reduce((a, p) => a + (p.value ?? 0), 0);
  const vals = att.points.flatMap((p) => (p.value === null ? [] : [p.value]));
  const avg = vals.length ? Math.round((vals.reduce((a, v) => a + v, 0) / vals.length) * 10) / 10 : null;
  return (
    <section aria-label="Trends" className="grid gap-3 lg:grid-cols-2">
      <DashCard title={`Collections, ${coll.granularity === "month" ? "by month" : "by day"}`} href="/reports" linkLabel="Reports" testId="trend-collections">
        <p className="tabular -mt-1 mb-1 font-[family-name:var(--font-display)] text-xl font-bold">
          {formatINR(Math.round(total * 100))} <span className="font-[family-name:var(--font-sans)] text-xs font-medium text-muted">net, last {RANGE_LABEL[range]}</span>
        </p>
        <CollectionsChart points={coll.points} granularity={coll.granularity} />
      </DashCard>
      <DashCard title="Attendance" href="/attendance" linkLabel="Attendance" testId="trend-attendance">
        <p className="tabular -mt-1 mb-1 font-[family-name:var(--font-display)] text-xl font-bold">
          {avg === null ? "-" : `${avg}%`} <span className="font-[family-name:var(--font-sans)] text-xs font-medium text-muted">average, last {RANGE_LABEL[range]}</span>
        </p>
        <AttendanceChart points={att.points} />
      </DashCard>
    </section>
  );
}

/** The four supporting charts: dues ageing, admissions, batch fill rate, test score distribution. */
export async function AnalyticsMore({ scope, range }: { scope: Scope; range: Range }) {
  const db = await getDb();
  const [ageing, adm, fill, bands] = await Promise.all([duesAgeing(db, scope), admissionsByMonth(db, scope), batchFill(db, scope), scoreDistribution(db, scope, { range })]);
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
