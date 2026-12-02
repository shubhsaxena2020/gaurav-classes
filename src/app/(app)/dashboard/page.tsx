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
import { actionLabel, timeAgo } from "@/lib/format";

export const metadata: Metadata = { title: "Dashboard" };
export const dynamic = "force-dynamic";

function Stat({ icon: Icon, label, value, hint, tone, href }: { icon: typeof Users; label: string; value: number | string; hint: string; tone: string; href?: string }) {
  const card = (
    <Card className={href ? "h-full p-5 transition-shadow hover:shadow-md" : "p-5"}>
      <div className="flex items-start justify-between">
        <p className="text-sm font-semibold text-muted">{label}</p>
        <span className={`grid size-9 place-items-center rounded-xl ${tone}`}>
          <Icon className="size-[18px]" aria-hidden />
        </span>
      </div>
      <p className="tabular mt-3 text-3xl font-extrabold tracking-tight text-foreground">{value}</p>
      <p className="mt-1 text-xs text-muted">{hint}</p>
    </Card>
  );
  return href ? (
    <Link href={href} prefetch={false}>
      {card}
    </Link>
  ) : (
    card
  );
}

export default async function DashboardPage() {
  const user = await requirePath("/dashboard");
  const db = await getDb();
  const full = scopeOf(user);
  const selected = await selectedBranchId();
  const scope = narrow(full, selected);
  const today = todayIST();
  const [branches, counts, events, students, pending, collected, dues] = await Promise.all([
    listBranches(db, scope),
    countByRole(db, scope),
    listAudit(db, scope, { limit: 8 }),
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

      <section aria-label="Key numbers" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <Stat icon={Building2} label="Active branches" value={activeBranches.length} hint={`${branches.length - activeBranches.length} inactive`} tone="bg-brand-tint text-brand" href="/branches" />
        <Stat icon={Users} label="Staff" value={counts.branch_admin + counts.teacher} hint={`${counts.branch_admin} admins, ${counts.teacher} teachers`} tone="bg-ok-tint text-ok" href="/staff" />
        <Stat icon={GraduationCap} label="Students" value={students} hint="Active students on file" tone="bg-accent-tint text-warn" href="/students" />
        <Stat icon={IndianRupee} label="Collected today" value={formatINR(collected.collectedPaise)} hint={`${collected.paymentCount} receipt${collected.paymentCount === 1 ? "" : "s"}`} tone="bg-ok-tint text-ok" href="/fees" />
        <Stat icon={Wallet} label="Fees outstanding" value={formatINR(dues.balancePaise)} hint={`${formatINR(dues.overduePaise)} overdue`} tone="bg-bad-tint text-bad" href="/fees/dues" />
        <Stat icon={Inbox} label="Admission requests" value={pending} hint={pending ? "Waiting for approval" : "Inbox is clear"} tone="bg-brand-tint text-brand" href="/admissions" />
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
      </div>
      <p className="mt-6 text-xs text-muted">Signed in as {ROLE_LABEL[user.role]}.</p>
    </>
  );
}
