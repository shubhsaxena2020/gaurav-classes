import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { Download } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { addDays, formatDate, formatINR, todayIST, isRealDate } from "@/lib/money";
import { duesSummary, pageDues } from "@/server/fees";
import { attendanceReport, collectionsReport, testsReport } from "@/server/reports";
import { listMyExports, EXPORT_KEEP_DAYS, type ExportRow } from "@/server/report-export";
import { fmtMarks } from "@/server/tests-core";
import { formatDateTime } from "@/lib/format";
import { narrow } from "@/server/scope";
import { Suspense } from "react";
import { AnalyticsMore, AnalyticsTop, RangePicker } from "@/components/dashboards/analytics";
import { CardSkeleton } from "@/components/dashboards/parts";
import { parseRange } from "@/server/analytics";
import { Pager } from "@/components/pager";
import { Badge, Button, Card, EmptyState, Field, Input, LinkButton, PageHeader } from "@/components/ui";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Reports" };
export const dynamic = "force-dynamic";

type Params = { range?: string; r?: string; from?: string; to?: string; month?: string; after?: string; sort?: string; queued?: string };
const TABS = [
  { r: "collections", label: "Collections" },
  { r: "dues", label: "Dues" },
  { r: "attendance", label: "Attendance" },
  { r: "tests", label: "Tests" },
] as const;
const isDate = (s?: string): s is string => !!s && isRealDate(s);
const isMonth = (s?: string): s is string => !!s && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await requirePath("/reports");
  const p = await searchParams;
  const kind = TABS.some((t) => t.r === p.r) ? (p.r as (typeof TABS)[number]["r"]) : "collections";
  const branch = await selectedBranchId();
  const scope = narrow(scopeOf(user), branch);
  const db = await getDb();
  const today = todayIST();
  const from = isDate(p.from) ? p.from : `${today.slice(0, 8)}01`;
  const to = isDate(p.to) && p.to >= from ? p.to : today;
  const month = isMonth(p.month) ? p.month : today.slice(0, 7);
  const range = parseRange(p.range);
  const branchQ = branch ? `&branch=${branch}` : "";
  const exportHref = `/reports/export?kind=${kind}${kind === "collections" || kind === "tests" ? `&from=${from}&to=${to}` : kind === "attendance" ? `&month=${month}` : ""}${branchQ}`;
  return (
    <>
      <PageHeader title="Reports" subtitle="Collections, dues, attendance and test results for the branch you picked at the top. The numbers come from daily summaries that are updated every time a payment, a refund, an attendance sheet or a test submission is saved." actions={<div className="flex flex-wrap gap-2"><LinkButton href={exportHref} prefetch={false} variant="secondary" data-testid="export-csv"><Download className="size-4" aria-hidden /> Download CSV</LinkButton><LinkButton href={`${exportHref}&background=1`} prefetch={false} variant="ghost" data-testid="export-background">Prepare in background</LinkButton></div>} />
      <section aria-label="Analytics" className="mb-6 space-y-3" data-testid="reports-analytics">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-[family-name:var(--font-display)] text-base font-bold">Analytics</h2>
          <RangePicker path="/reports" range={range} keep={{ r: p.r && kind !== "collections" ? kind : undefined }} />
        </div>
        <Suspense fallback={<div className="grid gap-3 lg:grid-cols-2"><CardSkeleton rows={3} label="Loading trends" /><CardSkeleton rows={3} className="max-lg:hidden" /></div>}>
          <AnalyticsTop scope={scope} range={range} />
        </Suspense>
        <Suspense fallback={<div className="grid gap-3 lg:grid-cols-2"><CardSkeleton rows={3} label="Loading charts" /><CardSkeleton rows={3} className="max-lg:hidden" /></div>}>
          <AnalyticsMore scope={scope} range={range} />
        </Suspense>
      </section>
      <nav aria-label="Reports" className="mb-6 overflow-x-auto">
        <ul className="flex min-w-max gap-1 rounded-xl border border-line bg-surface p-1 shadow-card">
          {TABS.map((t) => (
            <li key={t.r}>
              <Link href={`/reports?r=${t.r}`} prefetch={false} aria-current={kind === t.r ? "page" : undefined} className={cn("block rounded-lg px-4 py-2 text-sm font-semibold", kind === t.r ? "bg-brand text-brand-fg shadow-sm" : "text-muted hover:bg-background hover:text-foreground")}>
                {t.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {p.queued && <p role="status" className="mb-4 rounded-lg border border-line bg-surface px-4 py-3 text-sm" data-testid="export-queued">That report is large, so it is being prepared in the background. It will appear under &quot;Your downloads&quot; below when it is ready (refresh in a minute); it is kept for {EXPORT_KEEP_DAYS} days.</p>}
      {kind === "collections" && <Collections db={db} scope={scope} from={from} to={to} today={today} />}
      {kind === "dues" && <Dues db={db} scope={scope} today={today} after={p.after} sort={p.sort === "name" ? "name" : "overdue"} />}
      {kind === "attendance" && <AttendanceTab db={db} scope={scope} month={month} />}
      {kind === "tests" && <TestsTab db={db} scope={scope} from={from} to={to} today={today} after={p.after} />}
      <Downloads exports={await listMyExports(db, user.id)} />
    </>
  );
}

type Ctx = { db: Awaited<ReturnType<typeof getDb>>; scope: ReturnType<typeof narrow> };

async function Collections({ db, scope, from, to, today }: Ctx & { from: string; to: string; today: string }) {
  const rep = await collectionsReport(db, scope, { from, to, limit: 500 });
  const presets = [
    { label: "Today", from: today, to: today },
    { label: "Last 7 days", from: addDays(today, -6), to: today },
    { label: "This month", from: `${today.slice(0, 8)}01`, to: today },
  ];
  return (
    <>
      <form className="mb-4 flex flex-wrap items-end gap-3" role="search">
        <input type="hidden" name="r" value="collections" />
        <Field label="From">
          <Input type="date" name="from" defaultValue={from} max={today} />
        </Field>
        <Field label="To">
          <Input type="date" name="to" defaultValue={to} max={today} />
        </Field>
        <Button type="submit" variant="secondary">
          Show
        </Button>
        {presets.map((x) => (
          <LinkButton key={x.label} href={`/reports?r=collections&from=${x.from}&to=${x.to}`} variant="ghost">
            {x.label}
          </LinkButton>
        ))}
      </form>
      <section aria-label="Totals" className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Net collected" value={formatINR(rep.totals.netPaise)} hint={`${formatDate(from)} to ${formatDate(to)}`} id="rep-net" />
        <Stat label="Received" value={formatINR(rep.totals.receivedPaise)} hint={`${rep.totals.payments} receipts`} id="rep-received" />
        <Stat label="Refunded" value={formatINR(rep.totals.refundedPaise)} hint="Money paid back" id="rep-refunded" />
        <Stat label="By mode" value={rep.byMode.length ? rep.byMode.map((m) => `${m.mode.toUpperCase()} ${formatINR(m.netPaise)}`).join(" · ") : "-"} hint="Net of refunds" small />
      </section>
      {rep.byBranch.length > 1 && (
        <Card className="mb-5 divide-y divide-line">
          {rep.byBranch.map((b) => (
            <div key={b.branchId} className="flex items-center justify-between px-5 py-3 text-sm">
              <span className="font-semibold">{b.branchName}</span>
              <span className="tabular font-bold">{formatINR(b.netPaise)}</span>
            </div>
          ))}
        </Card>
      )}
      {!rep.rows.length ? (
        <EmptyState title="No payments in this period" body="Pick another date range." />
      ) : (
        <Card className="overflow-x-auto" data-testid="collections-table">
          <table className="w-full min-w-[40rem] text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs font-bold uppercase tracking-wide text-muted">
                <th className="px-4 py-2.5">Date</th>
                <th className="px-4 py-2.5">Branch</th>
                <th className="px-4 py-2.5">Mode</th>
                <th className="px-4 py-2.5 text-right">Receipts</th>
                <th className="px-4 py-2.5 text-right">Received</th>
                <th className="px-4 py-2.5 text-right">Refunded</th>
                <th className="px-4 py-2.5 text-right">Net</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rep.rows.map((r) => (
                <tr key={`${r.date}${r.branchId}${r.mode}`}>
                  <td className="tabular px-4 py-2">{formatDate(r.date)}</td>
                  <td className="px-4 py-2">{r.branchName}</td>
                  <td className="px-4 py-2 uppercase">{r.mode}</td>
                  <td className="tabular px-4 py-2 text-right">{r.payments}</td>
                  <td className="tabular px-4 py-2 text-right">{formatINR(r.receivedPaise)}</td>
                  <td className="tabular px-4 py-2 text-right">{r.refundedPaise ? formatINR(r.refundedPaise) : "-"}</td>
                  <td className="tabular px-4 py-2 text-right font-bold">{formatINR(r.netPaise)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-line font-extrabold">
                <td className="px-4 py-2.5" colSpan={3}>
                  Total
                </td>
                <td className="tabular px-4 py-2.5 text-right">{rep.totals.payments}</td>
                <td className="tabular px-4 py-2.5 text-right">{formatINR(rep.totals.receivedPaise)}</td>
                <td className="tabular px-4 py-2.5 text-right">{formatINR(rep.totals.refundedPaise)}</td>
                <td className="tabular px-4 py-2.5 text-right">{formatINR(rep.totals.netPaise)}</td>
              </tr>
            </tfoot>
          </table>
          {rep.truncated && <p className="px-4 py-2 text-xs text-muted">Showing the first 500 rows. The totals above cover every day in the range; Download CSV has every row.</p>}
        </Card>
      )}
    </>
  );
}

async function Dues({ db, scope, today, after, sort }: Ctx & { today: string; after?: string; sort: "name" | "overdue" }) {
  // Totals cover every student; the table is one page (use Download CSV for the full list).
  const [{ rows, next }, sum] = await Promise.all([pageDues(db, scope, { today, cursor: after, sort }), duesSummary(db, scope, { today })]);
  const total = sum.balancePaise;
  const over = sum.overduePaise;
  return (
    <>
      <section aria-label="Totals" className="mb-5 grid gap-3 sm:grid-cols-3">
        <Stat label="Outstanding" value={formatINR(total)} hint={`${sum.count} students`} id="rep-dues-total" />
        <Stat label="Overdue" value={formatINR(over)} hint={`${sum.overdueCount} students`} />
        <Stat label="Fees billed" value={formatINR(sum.billedPaise)} hint="For these students" />
      </section>
      <p className="mb-3 flex items-center gap-2 text-sm text-muted" data-testid="dues-sort">
        Sorted by {sort === "overdue" ? "most overdue first" : "student name"}.
        <Link href={`/reports?r=dues&sort=${sort === "overdue" ? "name" : "overdue"}`} prefetch={false} className="font-semibold text-brand hover:underline">
          {sort === "overdue" ? "Sort by name" : "Sort by most overdue"}
        </Link>
      </p>
      {!rows.length ? (
        <EmptyState title="Nothing due" body="Every enrolled student is paid up." />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[42rem] text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs font-bold uppercase tracking-wide text-muted">
                <th className="px-4 py-2.5">Student</th>
                <th className="px-4 py-2.5">Batch</th>
                <th className="px-4 py-2.5 text-right">Paid</th>
                <th className="px-4 py-2.5 text-right">Balance</th>
                <th className="px-4 py-2.5 text-right">Overdue</th>
                <th className="px-4 py-2.5">Next due</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.enrolmentId}>
                  <td className="px-4 py-2 font-semibold">{r.studentName}</td>
                  <td className="px-4 py-2 text-muted">{r.batchName}</td>
                  <td className="tabular px-4 py-2 text-right">{formatINR(r.netPaidPaise)}</td>
                  <td className="tabular px-4 py-2 text-right font-bold">{formatINR(r.balancePaise)}</td>
                  <td className={cn("tabular px-4 py-2 text-right", r.overduePaise > 0 && "font-bold text-bad")}>{r.overduePaise ? `${formatINR(r.overduePaise)} (${r.daysOverdue} d)` : "-"}</td>
                  <td className="tabular px-4 py-2">{r.nextDueOn ? formatDate(r.nextDueOn) : "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <Pager path="/reports" params={{ r: "dues", sort }} after={after} next={next} />
    </>
  );
}

async function AttendanceTab({ db, scope, month }: Ctx & { month: string }) {
  const rep = await attendanceReport(db, scope, { month, lowOnly: true, limit: 200 });
  const low = rep.rows;
  return (
    <>
      <form className="mb-4 flex flex-wrap items-end gap-3" role="search">
        <input type="hidden" name="r" value="attendance" />
        <Field label="Month">
          <Input type="month" name="month" defaultValue={month} />
        </Field>
        <Button type="submit" variant="secondary">
          Show
        </Button>
      </form>
      {!rep.batches.length ? (
        <EmptyState title="No batches" body="There are no batches in this view." />
      ) : (
        <div className="space-y-5">
          <Card className="overflow-x-auto" data-testid="attendance-table">
            <table className="w-full min-w-[34rem] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs font-bold uppercase tracking-wide text-muted">
                  <th className="px-4 py-2.5">Batch</th>
                  <th className="px-4 py-2.5 text-right">Classes marked</th>
                  <th className="px-4 py-2.5 text-right">Students</th>
                  <th className="px-4 py-2.5 text-right">Attendance</th>
                  <th className="px-4 py-2.5 text-right">Below 75%</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rep.batches.map((b) => (
                  <tr key={b.batchId}>
                    <td className="px-4 py-2">
                      <span className="font-semibold">{b.batchName}</span> <span className="text-xs text-muted">{b.branchName}</span>
                    </td>
                    <td className="tabular px-4 py-2 text-right">{b.sessions}</td>
                    <td className="tabular px-4 py-2 text-right">{b.students}</td>
                    <td className="tabular px-4 py-2 text-right font-bold">{b.percent === null ? "-" : `${b.percent}%`}</td>
                    <td className="tabular px-4 py-2 text-right">{b.lowCount ? <Badge tone="bad">{b.lowCount}</Badge> : "0"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          {low.length > 0 && (
            <section>
              <h2 className="mb-2 text-base font-bold">Students below 75%</h2>
              <Card className="divide-y divide-line">
                {low.map((r) => (
                  <div key={`${r.batchId}${r.studentId}`} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                    <span className="min-w-0 truncate">
                      <span className="font-semibold">{r.student}</span> <span className="text-xs text-muted">{r.batchName}</span>
                    </span>
                    <span className="tabular font-bold text-bad">{r.percent}%</span>
                  </div>
                ))}
              </Card>
              {rep.truncated && <p className="mt-2 text-xs text-muted">Showing the first {low.length}. Download the CSV for everyone.</p>}
            </section>
          )}
          <p className="text-xs text-muted">Late, leave and medical count as attended; only absent counts against a student. Cancelled and moved classes are never counted.</p>
        </div>
      )}
    </>
  );
}

async function TestsTab({ db, scope, from, to, today, after }: Ctx & { from: string; to: string; today: string; after?: string }) {
  const rep = await testsReport(db, scope, { from, to, cursor: after });
  const pct = (h: number, max: number) => (max ? `${Math.round((h * 1000) / max) / 10}%` : "-");
  return (
    <>
      <form className="mb-4 flex flex-wrap items-end gap-3" role="search">
        <input type="hidden" name="r" value="tests" />
        <Field label="Tests closed from">
          <Input type="date" name="from" defaultValue={from} max={today} />
        </Field>
        <Field label="To">
          <Input type="date" name="to" defaultValue={to} max={today} />
        </Field>
        <Button type="submit" variant="secondary">
          Show
        </Button>
      </form>
      <section aria-label="Totals" className="mb-5 grid gap-3 sm:grid-cols-3">
        <Stat label="Tests with results" value={String(rep.totals.tests)} hint={`${formatDate(from)} to ${formatDate(to)}`} id="rep-tests-count" />
        <Stat label="Submitted attempts" value={String(rep.totals.attempts)} hint="All students" id="rep-tests-attempts" />
        <Stat label="Passed" value={rep.totals.attempts ? `${rep.totals.passed} (${Math.round((rep.totals.passed * 1000) / rep.totals.attempts) / 10}%)` : "-"} hint="At least 40% of the marks" />
      </section>
      {!rep.page.rows.length ? (
        <EmptyState title="No test results in this period" body="Results appear once students submit a test that closed in the range." />
      ) : (
        <div className="space-y-5">
          <Card className="overflow-x-auto" data-testid="tests-table">
            <table className="w-full min-w-[44rem] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs font-bold uppercase tracking-wide text-muted">
                  <th className="px-4 py-2.5">Test</th>
                  <th className="px-4 py-2.5">Batch</th>
                  <th className="px-4 py-2.5">Closed</th>
                  <th className="px-4 py-2.5 text-right">Attempts</th>
                  <th className="px-4 py-2.5 text-right">Average</th>
                  <th className="px-4 py-2.5 text-right">Highest</th>
                  <th className="px-4 py-2.5 text-right">Passed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rep.page.rows.map((t) => (
                  <tr key={t.testId}>
                    <td className="px-4 py-2 font-semibold">{t.title}</td>
                    <td className="px-4 py-2 text-muted">{t.batchName}</td>
                    <td className="tabular px-4 py-2">{formatDateTime(t.endsAt)}</td>
                    <td className="tabular px-4 py-2 text-right">{t.attempts}</td>
                    <td className="tabular px-4 py-2 text-right">
                      {fmtMarks(t.averageHundredths)} / {fmtMarks(t.maxMarksHundredths)} <span className="text-xs text-muted">({pct(t.averageHundredths, t.maxMarksHundredths)})</span>
                    </td>
                    <td className="tabular px-4 py-2 text-right">{fmtMarks(t.highestHundredths)}</td>
                    <td className="tabular px-4 py-2 text-right">{t.passed}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <Pager path="/reports" params={{ r: "tests", from, to }} after={after} next={rep.page.next} />
          {rep.batches.length > 0 && (
            <section>
              <h2 className="mb-2 text-base font-bold">By batch</h2>
              <Card className="divide-y divide-line">
                {rep.batches.map((b) => (
                  <div key={b.batchId} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
                    <span className="min-w-0 truncate">
                      <span className="font-semibold">{b.batchName}</span> <span className="text-xs text-muted">{b.branchName}</span>
                    </span>
                    <span className="tabular text-muted">
                      {b.tests} test{b.tests === 1 ? "" : "s"} &middot; {b.attempts} attempts &middot; average {fmtMarks(b.averageHundredths)} &middot; highest {fmtMarks(b.highestHundredths)} &middot; {b.passed} passed
                    </span>
                  </div>
                ))}
              </Card>
            </section>
          )}
        </div>
      )}
    </>
  );
}

function Downloads({ exports }: { exports: ExportRow[] }) {
  if (!exports.length) return null;
  return (
    <section className="mt-8" aria-label="Your downloads" data-testid="exports">
      <h2 className="mb-2 text-base font-bold">Your downloads</h2>
      <Card className="divide-y divide-line">
        {exports.map((e) => (
          <div key={e.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
            <span className="min-w-0">
              <span className="font-semibold">{e.filename || e.kind}</span> <span className="text-xs text-muted">{e.rows.toLocaleString("en-IN")} rows, asked {formatDateTime(e.createdAt)}</span>
            </span>
            {e.status === "done" ? (
              <span className="flex items-center gap-3">
                <span className="text-xs text-muted">kept until {formatDateTime(e.expiresAt)}</span>
                <LinkButton href={`/reports/export/${e.id}`} prefetch={false} variant="secondary">
                  <Download className="size-4" aria-hidden /> Download
                </LinkButton>
              </span>
            ) : e.status === "failed" ? (
              <Badge tone="bad">Could not be built: {e.error || "try again"}</Badge>
            ) : (
              <Badge tone="neutral">Preparing</Badge>
            )}
          </div>
        ))}
      </Card>
    </section>
  );
}

function Stat({ label, value, hint, id, small }: { label: string; value: string; hint: string; id?: string; small?: boolean }) {
  return (
    <Card className="p-4">
      <p className="text-xs font-bold uppercase tracking-wide text-muted">{label}</p>
      <p className={cn("tabular mt-1 font-extrabold", small ? "text-sm leading-6" : "text-2xl")} data-testid={id}>
        {value}
      </p>
      <p className="text-xs text-muted">{hint}</p>
    </Card>
  );
}
