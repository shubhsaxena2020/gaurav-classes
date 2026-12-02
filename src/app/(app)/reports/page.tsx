import type { Metadata } from "next";
import Link from "next/link";
import { Download } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { addDays, formatDate, formatINR, todayIST, isRealDate } from "@/lib/money";
import { duesSummary, pageDues } from "@/server/fees";
import { attendanceReport, collectionsReport } from "@/server/reports";
import { narrow } from "@/server/scope";
import { Pager } from "@/components/pager";
import { Badge, Button, Card, EmptyState, Field, Input, LinkButton, PageHeader } from "@/components/ui";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Reports" };
export const dynamic = "force-dynamic";

type Params = { r?: string; from?: string; to?: string; month?: string; after?: string };
const TABS = [
  { r: "collections", label: "Collections" },
  { r: "dues", label: "Dues" },
  { r: "attendance", label: "Attendance" },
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
  const branchQ = branch ? `&branch=${branch}` : "";
  const exportHref = `/reports/export?kind=${kind}${kind === "collections" ? `&from=${from}&to=${to}` : kind === "attendance" ? `&month=${month}` : ""}${branchQ}`;
  return (
    <>
      <PageHeader title="Reports" subtitle="Collections, dues and attendance for the branch you picked at the top. Every number is computed from the payments and attendance records." actions={<LinkButton href={exportHref} prefetch={false} variant="secondary" data-testid="export-csv"><Download className="size-4" aria-hidden /> Download CSV</LinkButton>} />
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
      {kind === "collections" && <Collections db={db} scope={scope} from={from} to={to} today={today} />}
      {kind === "dues" && <Dues db={db} scope={scope} today={today} after={p.after} />}
      {kind === "attendance" && <AttendanceTab db={db} scope={scope} month={month} />}
    </>
  );
}

type Ctx = { db: Awaited<ReturnType<typeof getDb>>; scope: ReturnType<typeof narrow> };

async function Collections({ db, scope, from, to, today }: Ctx & { from: string; to: string; today: string }) {
  const rep = await collectionsReport(db, scope, { from, to });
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
        </Card>
      )}
    </>
  );
}

async function Dues({ db, scope, today, after }: Ctx & { today: string; after?: string }) {
  // Totals cover every student; the table is one page (use Download CSV for the full list).
  const [{ rows, next }, sum] = await Promise.all([pageDues(db, scope, { today, cursor: after }), duesSummary(db, scope, { today })]);
  const total = sum.balancePaise;
  const over = sum.overduePaise;
  return (
    <>
      <section aria-label="Totals" className="mb-5 grid gap-3 sm:grid-cols-3">
        <Stat label="Outstanding" value={formatINR(total)} hint={`${sum.count} students`} id="rep-dues-total" />
        <Stat label="Overdue" value={formatINR(over)} hint={`${sum.overdueCount} students`} />
        <Stat label="Fees billed" value={formatINR(sum.billedPaise)} hint="For these students" />
      </section>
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
      <Pager path="/reports" params={{ r: "dues" }} after={after} next={next} />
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
