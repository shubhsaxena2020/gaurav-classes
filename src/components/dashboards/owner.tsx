import Link from "@/components/ui/link";
import { GraduationCap, Inbox, TrendingUp, Wallet } from "lucide-react";
import { StatTile } from "@/components/ui/stat-tile";
import { LOW_ATTENDANCE_PERCENT } from "@/lib/attendance-rules";
import { countPendingRequests } from "@/server/admissions";
import { branchComparison, duesTotalOnce } from "@/server/dashboards";
import { feeSummary } from "@/server/fees";
import { pendingRequestCount } from "@/server/requests";
import { countStudents } from "@/server/stats";
import { SoftEmpty, inrCompact } from "./parts";
import { getDb, type DashCtx } from "./context";

function Tile({ href, ...p }: { href: string } & React.ComponentProps<typeof StatTile>) {
  return (
    <Link href={href} prefetch={false} className="block rounded-xl focus-visible:outline-2" data-testid={`tile-${p.label.toLowerCase().replace(/[^a-z]+/g, "-")}`}>
      <StatTile {...p} className="h-full" />
    </Link>
  );
}

/** Four headline numbers (collections today fold into "this month"; classes today live on the timetable). Collections come from the daily summary and dues from one aggregate, so this stays fast at 10,000 students. */
export async function OwnerKpis({ ctx }: { ctx: DashCtx }) {
  const db = await getDb();
  const { scope, today } = ctx;
  const [students, todayFees, monthFees, dues, admissions, requests] = await Promise.all([
    countStudents(db, scope),
    feeSummary(db, scope, { from: today, to: today }),
    feeSummary(db, scope, { from: `${today.slice(0, 7)}-01`, to: today }),
    duesTotalOnce(db, scope, today),
    countPendingRequests(db, scope),
    pendingRequestCount(db, scope),
  ]);
  const waiting = admissions + requests;
  return (
    <section aria-label="Key numbers" className="stagger grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Tile href="/students" label="Active students" value={students} hint="Across the centre" icon={<GraduationCap aria-hidden />} tone="brand" />
      <Tile href="/reports" label="Collected this month" value={Math.round(monthFees.collectedPaise / 100)} inr hint={`${inrCompact(todayFees.collectedPaise)} today, ${todayFees.paymentCount} receipt${todayFees.paymentCount === 1 ? "" : "s"}`} icon={<TrendingUp aria-hidden />} tone="ok" />
      <Tile href="/fees/dues" label="Overdue fees" value={Math.round(dues.overduePaise / 100)} inr hint={`of ${inrCompact(dues.balancePaise)} outstanding`} icon={<Wallet aria-hidden />} tone={dues.overduePaise > 0 ? "bad" : "ok"} />
      <Tile href={admissions ? "/admissions" : "/approvals"} label="Waiting for you" value={waiting} hint={`${admissions} admission${admissions === 1 ? "" : "s"}, ${requests} request${requests === 1 ? "" : "s"}`} icon={<Inbox aria-hidden />} tone="brand" />
    </section>
  );
}

/** The centres side by side as one compact table; the row opens that branch. Lives in a collapsed section on the dashboard. */
export async function OwnerBranches({ ctx }: { ctx: DashCtx }) {
  const db = await getDb();
  const rows = await branchComparison(db, ctx.scope, ctx.today);
  if (!rows.length) return <SoftEmpty text="No branches in view yet." action={{ href: "/branches/new", label: "Add a branch" }} />;
  return (
    <div className="overflow-x-auto" data-testid="branch-cards">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="t-label text-left">
            <th scope="col" className="py-2 pr-3 font-semibold">Branch</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">Students</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">Collected this month</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">Overdue</th>
            <th scope="col" className="py-2 pl-3 text-right font-semibold">Attendance</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((b) => {
            const low = b.attendancePct !== null && b.attendancePct < LOW_ATTENDANCE_PERCENT;
            return (
              <tr key={b.branchId} data-testid="branch-card">
                <td className="py-2.5 pr-3 font-medium">
                  <Link href={`/branches/${b.branchId}`} prefetch={false} className="hover:text-brand">
                    {b.name}
                  </Link>
                </td>
                <td className="tabular px-3 py-2.5 text-right">{b.students.toLocaleString("en-IN")}</td>
                <td className="tabular px-3 py-2.5 text-right">{inrCompact(b.collectedMonthPaise)}</td>
                <td className={`tabular px-3 py-2.5 text-right ${b.overduePaise > 0 ? "text-bad" : "text-muted"}`}>{inrCompact(b.overduePaise)}</td>
                <td className={`tabular py-2.5 pl-3 text-right ${low ? "text-bad" : ""}`}>{b.attendancePct === null ? "-" : `${Math.round(b.attendancePct)}%`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
