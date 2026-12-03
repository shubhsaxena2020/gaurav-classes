import { Suspense } from "react";
import Link from "next/link";
import { Building2, GraduationCap, IndianRupee, Inbox, Users, Wallet } from "lucide-react";
import type { Metadata } from "next";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { ROLE_LABEL } from "@/lib/permissions";
import { listBranches } from "@/server/branches";
import { listAudit } from "@/server/audit-queries";
import { countByRole, countStudents } from "@/server/stats";
import { countPendingRequests } from "@/server/admissions";
import { feeSummary, totalDues } from "@/server/fees";
import { formatINR, todayIST } from "@/lib/money";
import { narrow } from "@/server/scope";
import { Badge, Card, PageHeader } from "@/components/ui";
import { StatTile } from "@/components/ui/stat-tile";
import { SkeletonPanel } from "@/components/ui/skeleton";
import type { Scope } from "@/server/scope";
import type { DB } from "@/db";
import { actionLabel, timeAgo } from "@/lib/format";

export const metadata: Metadata = { title: "Dashboard" };
export const dynamic = "force-dynamic";

function Stat({ icon: Icon, label, value, hint, tone, href }: { icon: typeof Users; label: string; value: number | string; hint: string; tone: "brand" | "ok" | "accent" | "bad"; href?: string }) {
  const card = <StatTile label={label} value={value} hint={hint} tone={tone} icon={<Icon className="size-[18px]" aria-hidden />} className="h-full" />;
  return href ? (
    <Link href={href} className="block rounded-2xl">
      {card}
    </Link>
  ) : (
    card
  );
}

/** Its own async component so the key numbers never wait for the audit-log query: it streams in behind a skeleton. */
async function RecentActivity({ db, scope }: { db: DB; scope: Scope }) {
  const events = await listAudit(db, scope, { limit: 8 });
  return (
        <Card className="lg:col-span-2">
            <div className="border-b border-line px-5 py-4">
              <h2 className="text-base font-bold">Recent activity</h2>
            </div>
            <ul className="divide-y divide-line">
              {events.map((e) => (
                <li key={e.id} className="px-5 py-3">
                  <p className="text-sm font-semibold">{actionLabel(e.action)}</p>
                  <p className="text-xs text-muted">
                    {e.userName || "System"} &middot; {timeAgo(e.createdAt)}
                  </p>
                </li>
              ))}
              {!events.length && <li className="px-5 py-8 text-center text-sm text-muted">Nothing yet.</li>}
            </ul>
          </Card>
  
  );
}

export default async function DashboardPage() {
  const user = await requirePath("/dashboard");
  const db = await getDb();
  const full = scopeOf(user);
  const selected = await selectedBranchId();
  const scope = narrow(full, selected);
  const today = todayIST();
  const [branches, counts, students, pending, collected, dues] = await Promise.all([
    listBranches(db, scope),
    countByRole(db, scope),
    countStudents(db, scope),
    countPendingRequests(db, scope),
    feeSummary(db, scope, { from: today, to: today }),
    totalDues(db, scope),
  ]);
  const activeBranches = branches.filter((b) => b.active);
  const scopeLabel = scope.all ? "all branches" : branches.length === 1 ? branches[0].name : `${branches.length} branches`;

  return (
    <>
      <PageHeader title={`Good day, ${user.name.split(" ")[0]}`} subtitle={`Overview of ${scopeLabel}.`} />

      <section aria-label="Key numbers" className="stagger grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <Stat icon={Building2} label="Active branches" value={activeBranches.length} hint={`${branches.length - activeBranches.length} inactive`} tone="brand" href="/branches" />
        <Stat icon={Users} label="Staff" value={counts.branch_admin + counts.teacher} hint={`${counts.branch_admin} admins, ${counts.teacher} teachers`} tone="ok" href="/staff" />
        <Stat icon={GraduationCap} label="Students" value={students} hint="Active students on file" tone="accent" href="/students" />
        <Stat icon={IndianRupee} label="Collected today" value={formatINR(collected.collectedPaise)} hint={`${collected.paymentCount} receipt${collected.paymentCount === 1 ? "" : "s"}`} tone="ok" href="/fees" />
        <Stat icon={Wallet} label="Fees outstanding" value={formatINR(dues.balancePaise)} hint={`${formatINR(dues.overduePaise)} overdue`} tone="bad" href="/fees/dues" />
        <Stat icon={Inbox} label="Admission requests" value={pending} hint={pending ? "Waiting for approval" : "Inbox is clear"} tone="brand" href="/admissions" />
      </section>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <div className="flex items-center justify-between border-b border-line px-5 py-4">
            <h2 className="text-base font-bold">Branches</h2>
            <span className="text-xs font-medium text-muted">{branches.length} in view</span>
          </div>
          <ul className="divide-y divide-line">
            {branches.map((b) => (
              <li key={b.id} className="flex items-center gap-4 px-5 py-4">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-ink text-sm font-bold text-accent">{b.code}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold">{b.name}</p>
                  <p className="truncate text-xs text-muted">{b.address || "No address yet"}</p>
                </div>
                <div className="text-right">
                  <p className="tabular text-sm font-bold">{b.staffCount}</p>
                  <p className="text-xs text-muted">staff</p>
                </div>
                <Badge tone={b.active ? "ok" : "neutral"}>{b.active ? "Active" : "Inactive"}</Badge>
              </li>
            ))}
            {!branches.length && <li className="px-5 py-8 text-center text-sm text-muted">No branches in view.</li>}
          </ul>
        </Card>

        <Suspense fallback={<div className="lg:col-span-2"><SkeletonPanel rows={5} label="Loading recent activity" /></div>}>
          <RecentActivity db={db} scope={scope} />
        </Suspense>
      </div>
      <p className="mt-6 text-xs text-muted">Signed in as {ROLE_LABEL[user.role]}.</p>
    </>
  );
}
