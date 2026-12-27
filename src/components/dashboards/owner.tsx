import Link from "@/components/ui/link";
import { GraduationCap, Inbox, TrendingUp, Wallet } from "lucide-react";
import { StatTile } from "@/components/ui/stat-tile";
import { formatINR } from "@/lib/money";
import { headline, dashboardDues, getDb, type DashCtx } from "./context";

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
  const [{students, todayFees, monthFees, admissions, requests}, dues] = await Promise.all([
    headline(ctx,db), dashboardDues(ctx,db),
  ]);
  const waiting = admissions + requests;
  return (
    <section aria-label="Key numbers" className="stagger grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Tile href="/students" label="Active students" value={students} hint="Enrolled at the centre" icon={<GraduationCap aria-hidden />} tone="brand" />
      <Tile href="/reports" label="Collected this month" value={Math.round(monthFees.collectedPaise / 100)} inr hint={`${formatINR(todayFees.collectedPaise)} today, ${todayFees.paymentCount} receipt${todayFees.paymentCount === 1 ? "" : "s"}`} icon={<TrendingUp aria-hidden />} tone="ok" />
      <Tile href="/fees/dues" label="Overdue fees" value={Math.round(dues.overduePaise / 100)} inr hint={`of ${formatINR(dues.balancePaise)} outstanding`} icon={<Wallet aria-hidden />} tone={dues.overduePaise > 0 ? "bad" : "ok"} />
      <Tile href={admissions ? "/admissions" : "/approvals"} label="Waiting for you" value={waiting} hint={`${admissions} admission${admissions === 1 ? "" : "s"}, ${requests} request${requests === 1 ? "" : "s"}`} icon={<Inbox aria-hidden />} tone="brand" />
    </section>
  );
}
