import Link from "@/components/ui/link";
import { AlertTriangle, Building2, CalendarCheck, ClipboardX, GraduationCap, IndianRupee, Inbox, TrendingUp, Wallet } from "lucide-react";
import { Badge } from "@/components/ui";
import { StatTile } from "@/components/ui/stat-tile";
import { ProgressRing } from "@/components/ui/progress-ring";
import { formatDate, formatINR, addDays } from "@/lib/money";
import { LOW_ATTENDANCE_PERCENT } from "@/lib/attendance-rules";
import { countPendingRequests } from "@/server/admissions";
import { collectionsTrend, attendanceTrend, branchComparison, dayOps, duesTotalOnce, lowAttendanceBatches, unmarkedClasses } from "@/server/dashboards";
import { feeSummary } from "@/server/fees";
import { pendingRequestCount } from "@/server/requests";
import { countStudents } from "@/server/stats";
import { formatHm } from "@/server/timetable";
import { CompareBar, TrendChart } from "./charts";
import { DashCard, SoftEmpty, inrCompact } from "./parts";
import { getDb, prepareToday, type DashCtx } from "./context";

function Tile({ href, ...p }: { href: string } & React.ComponentProps<typeof StatTile>) {
  return (
    <Link href={href} prefetch={false} className="block rounded-2xl focus-visible:outline-2" data-testid={`tile-${p.label.toLowerCase().replace(/[^a-z]+/g, "-")}`}>
      <StatTile {...p} className="h-full" />
    </Link>
  );
}

/** Six headline numbers. Collections come from the daily summary and dues from one aggregate, so this stays fast at 10,000 students. */
export async function OwnerKpis({ ctx }: { ctx: DashCtx }) {
  const db = await getDb();
  const { scope, today } = ctx;
  await prepareToday(ctx);
  const [students, todayFees, monthFees, dues, ops, admissions, requests] = await Promise.all([
    countStudents(db, scope),
    feeSummary(db, scope, { from: today, to: today }),
    feeSummary(db, scope, { from: `${today.slice(0, 7)}-01`, to: today }),
    duesTotalOnce(db, scope, today),
    dayOps(db, scope, today),
    countPendingRequests(db, scope),
    pendingRequestCount(db, scope),
  ]);
  const waiting = admissions + requests;
  return (
    <section aria-label="Key numbers" className="stagger grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
      <Tile href="/students" label="Active students" value={students} hint="On file across the centre" icon={<GraduationCap className="size-[18px]" aria-hidden />} tone="brand" />
      <Tile href="/fees/payments" label="Collected today" value={Math.round(todayFees.collectedPaise / 100)} inr hint={`${todayFees.paymentCount} receipt${todayFees.paymentCount === 1 ? "" : "s"}`} icon={<IndianRupee className="size-[18px]" aria-hidden />} tone="ok" />
      <Tile href="/reports" label="This month" value={Math.round(monthFees.collectedPaise / 100)} inr hint={`${monthFees.paymentCount} receipts so far`} icon={<TrendingUp className="size-[18px]" aria-hidden />} tone="ok" />
      <Tile href="/fees/dues" label="Overdue fees" value={Math.round(dues.overduePaise / 100)} inr hint={`of ${inrCompact(dues.balancePaise)} outstanding`} icon={<Wallet className="size-[18px]" aria-hidden />} tone="bad" />
      <Tile href="/timetable" label="Classes today" value={ops.running} hint={ops.running ? `${ops.marked} marked, ${ops.pending} to mark${ops.cancelled ? `, ${ops.cancelled} cancelled` : ""}` : "No classes scheduled"} icon={<CalendarCheck className="size-[18px]" aria-hidden />} tone="brand" />
      <Tile href={admissions ? "/admissions" : "/approvals"} label="Waiting for you" value={waiting} hint={`${admissions} admission${admissions === 1 ? "" : "s"}, ${requests} request${requests === 1 ? "" : "s"}`} icon={<Inbox className="size-[18px]" aria-hidden />} tone="accent" />
    </section>
  );
}

/** Branch cards: the same four numbers per branch, drawn against the largest so a weak branch is obvious at a glance. Each card opens that branch. */
export async function OwnerBranches({ ctx }: { ctx: DashCtx }) {
  const db = await getDb();
  const rows = await branchComparison(db, ctx.scope, ctx.today);
  if (!rows.length) return <SoftEmpty text="No branches in view yet." action={{ href: "/branches/new", label: "Add a branch" }} />;
  const maxStudents = Math.max(...rows.map((r) => r.students), 1);
  const maxMoney = Math.max(...rows.map((r) => r.collectedMonthPaise), 1);
  const maxOver = Math.max(...rows.map((r) => r.overduePaise), 1);
  return (
    <section aria-label="Centres compared" className="stagger grid gap-4 md:grid-cols-2 xl:grid-cols-3" data-testid="branch-cards">
      {rows.map((b) => {
        const low = b.attendancePct !== null && b.attendancePct < LOW_ATTENDANCE_PERCENT;
        return (
          <Link key={b.branchId} href={`/branches/${b.branchId}`} prefetch={false} className="lift block rounded-2xl border border-line bg-surface p-5 shadow-card" data-testid="branch-card">
            <div className="flex items-center gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-ink text-sm font-bold text-accent">{b.code}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-[family-name:var(--font-display)] text-base font-bold">{b.name}</p>
                <p className="text-xs text-muted">{b.students.toLocaleString("en-IN")} active students</p>
              </div>
              <ProgressRing percent={b.attendancePct ?? 0} size={52} stroke={6} tone={b.attendancePct === null ? "brand" : low ? "bad" : "ok"} label={`${b.name} attendance this month`}>
                {b.attendancePct === null ? "-" : `${Math.round(b.attendancePct)}%`}
              </ProgressRing>
            </div>
            <div className="mt-4 space-y-3 text-sm">
              <div>
                <div className="mb-1 flex items-baseline justify-between gap-2">
                  <span className="text-xs font-semibold text-muted">Collected this month</span>
                  <span className="tabular font-bold">{inrCompact(b.collectedMonthPaise)}</span>
                </div>
                <CompareBar value={b.collectedMonthPaise} max={maxMoney} tone="ok" label={`${b.name} collections this month ${formatINR(b.collectedMonthPaise)}`} />
              </div>
              <div>
                <div className="mb-1 flex items-baseline justify-between gap-2">
                  <span className="text-xs font-semibold text-muted">Active students</span>
                  <span className="tabular font-bold">{b.students.toLocaleString("en-IN")}</span>
                </div>
                <CompareBar value={b.students} max={maxStudents} tone="brand" label={`${b.name} students ${b.students}`} />
              </div>
              <div>
                <div className="mb-1 flex items-baseline justify-between gap-2">
                  <span className="text-xs font-semibold text-muted">Overdue fees</span>
                  <span className={`tabular font-bold ${b.overduePaise > 0 ? "text-bad" : "text-ok"}`}>
                    {inrCompact(b.overduePaise)}
                    {b.overdueCount > 0 && <span className="font-medium text-muted"> · {b.overdueCount} student{b.overdueCount === 1 ? "" : "s"}</span>}
                  </span>
                </div>
                <CompareBar value={b.overduePaise} max={maxOver} tone="bad" label={`${b.name} overdue ${formatINR(b.overduePaise)}`} />
              </div>
            </div>
            <p className="mt-3 flex items-center gap-2 text-xs text-muted">
              Today {inrCompact(b.collectedTodayPaise)}
              {low && <Badge tone="bad">Attendance low</Badge>}
            </p>
          </Link>
        );
      })}
    </section>
  );
}

/** Two light charts: collections per day and attendance per day, last 30 days. */
export async function OwnerTrends({ ctx }: { ctx: DashCtx }) {
  const db = await getDb();
  const [coll, att] = await Promise.all([collectionsTrend(db, ctx.scope, ctx.today, 30), attendanceTrend(db, ctx.scope, ctx.today, 30)]);
  const total = coll.reduce((a, p) => a + p.value, 0);
  const days = att.flatMap((p) => (p.value === null ? [] : [p.value]));
  const avg = days.length ? Math.round((days.reduce((a, v) => a + v, 0) / days.length) * 10) / 10 : null;
  return (
    <section aria-label="Trends" className="stagger grid gap-4 lg:grid-cols-2">
      <DashCard title="Collections, last 30 days" href="/reports" linkLabel="Reports" testId="trend-collections">
        <p className="tabular -mt-1 mb-2 font-[family-name:var(--font-display)] text-2xl font-bold">
          {formatINR(total)} <span className="font-[family-name:var(--font-sans)] text-xs font-medium text-muted">received minus refunds</span>
        </p>
        <TrendChart points={coll} label="Collections per day, last 30 days" format={(v) => formatINR(v)} color="var(--ok)" />
      </DashCard>
      <DashCard title="Attendance, last 30 days" href="/attendance" linkLabel="Attendance" testId="trend-attendance">
        <p className="tabular -mt-1 mb-2 font-[family-name:var(--font-display)] text-2xl font-bold">
          {avg === null ? "-" : `${avg}%`} <span className="font-[family-name:var(--font-sans)] text-xs font-medium text-muted">average over {days.length} days with classes</span>
        </p>
        <TrendChart points={att.filter((p) => p.value !== null)} label="Attendance percentage per day, last 30 days (days without classes are skipped)" format={(v) => `${v}%`} domain={[Math.max(0, Math.floor(Math.min(...days, 90) / 10) * 10 - 10), 100]} color="var(--brand)" />
      </DashCard>
    </section>
  );
}

/** What needs the owner's attention: weak batches, classes nobody marked yesterday, the most overdue branches. */
export async function OwnerAlerts({ ctx }: { ctx: DashCtx }) {
  const db = await getDb();
  const { scope, today, nowMin } = ctx;
  const yesterday = addDays(today, -1);
  await prepareToday(ctx);
  const [low, unmarked, branches] = await Promise.all([lowAttendanceBatches(db, scope, today, 5), unmarkedClasses(db, scope, { from: yesterday, to: yesterday, today, nowMin, limit: 5 }), branchComparison(db, scope, today)]);
  const worst = [...branches].filter((b) => b.overduePaise > 0).sort((a, b) => b.overduePaise - a.overduePaise).slice(0, 4);
  return (
    <section aria-label="Needs attention" className="stagger grid gap-4 lg:grid-cols-3">
      <DashCard title="Low attendance batches" href="/attendance" linkLabel="Attendance" testId="alert-low-attendance">
        {low.length ? (
          <ul className="-my-1 divide-y divide-line">
            {low.map((b) => (
              <li key={b.batchId} className="flex items-center gap-3 py-2.5">
                <AlertTriangle className="size-4 shrink-0 text-warn" aria-hidden />
                <div className="min-w-0 flex-1">
                  <Link href={`/attendance/${b.batchId}/report`} prefetch={false} className="block truncate text-sm font-semibold hover:text-brand">
                    {b.batchName}
                  </Link>
                  <p className="truncate text-xs text-muted">
                    {b.branchName} · {b.lowStudents} of {b.students} students below {LOW_ATTENDANCE_PERCENT}%
                  </p>
                </div>
                <Badge tone={b.percent < LOW_ATTENDANCE_PERCENT ? "bad" : "warn"}>{b.percent}%</Badge>
              </li>
            ))}
          </ul>
        ) : (
          <SoftEmpty text="Every batch is above 85% this month." />
        )}
      </DashCard>
      <DashCard title="Unmarked yesterday" href="/attendance" linkLabel="Open attendance" testId="alert-unmarked">
        {unmarked.total ? (
          <>
            <p className="mb-2 text-sm text-muted">
              <b className="text-bad">{unmarked.total}</b> class{unmarked.total === 1 ? "" : "es"} on {formatDate(yesterday)} ha{unmarked.total === 1 ? "s" : "ve"} no attendance saved.
            </p>
            <ul className="-my-1 divide-y divide-line">
              {unmarked.rows.map((c) => (
                <li key={c.id} className="flex items-center gap-3 py-2.5">
                  <ClipboardX className="size-4 shrink-0 text-bad" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{c.subject || c.batchName}</p>
                    <p className="truncate text-xs text-muted">
                      {c.batchName} · {c.branchName} · {formatHm(c.startMin)}
                      {c.teacherName ? ` · ${c.teacherName}` : ""}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <SoftEmpty text="Every class yesterday has its attendance saved." />
        )}
      </DashCard>
      <DashCard title="High dues" href="/fees/dues" linkLabel="All dues" testId="alert-dues">
        {worst.length ? (
          <ul className="-my-1 divide-y divide-line">
            {worst.map((b) => (
              <li key={b.branchId} className="flex items-center gap-3 py-2.5">
                <Building2 className="size-4 shrink-0 text-muted" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{b.name}</p>
                  <p className="truncate text-xs text-muted">{b.overdueCount} student{b.overdueCount === 1 ? "" : "s"} overdue</p>
                </div>
                <span className="tabular text-sm font-bold text-bad">{inrCompact(b.overduePaise)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <SoftEmpty text="No overdue fees. Nice." />
        )}
      </DashCard>
    </section>
  );
}
