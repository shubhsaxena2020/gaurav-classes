import { Building2, GraduationCap, ScrollText, Users } from "lucide-react";
import type { Metadata } from "next";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { ROLE_LABEL } from "@/lib/permissions";
import { listBranches } from "@/server/branches";
import { listAudit } from "@/server/audit-queries";
import { countByRole } from "@/server/stats";
import { narrow } from "@/server/scope";
import { Badge, Card, PageHeader } from "@/components/ui";
import { actionLabel, timeAgo } from "@/lib/format";

export const metadata: Metadata = { title: "Dashboard" };
export const dynamic = "force-dynamic";

function Stat({ icon: Icon, label, value, hint, tone }: { icon: typeof Users; label: string; value: number | string; hint: string; tone: string }) {
  return (
    <Card className="p-5">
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
}

export default async function DashboardPage() {
  const user = await requirePath("/dashboard");
  const db = await getDb();
  const full = scopeOf(user);
  const selected = await selectedBranchId();
  const scope = narrow(full, selected);
  const [branches, counts, events] = await Promise.all([listBranches(db, scope), countByRole(db, scope), listAudit(db, scope, { limit: 8 })]);
  const activeBranches = branches.filter((b) => b.active);
  const scopeLabel = scope.all ? "all branches" : branches.length === 1 ? branches[0].name : `${branches.length} branches`;

  return (
    <>
      <PageHeader title={`Good day, ${user.name.split(" ")[0]}`} subtitle={`Overview of ${scopeLabel}.`} />

      <section aria-label="Key numbers" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat icon={Building2} label="Active branches" value={activeBranches.length} hint={`${branches.length - activeBranches.length} inactive`} tone="bg-brand-tint text-brand" />
        <Stat icon={Users} label="Staff" value={counts.branch_admin + counts.teacher} hint={`${counts.branch_admin} admins, ${counts.teacher} teachers`} tone="bg-ok-tint text-ok" />
        <Stat icon={GraduationCap} label="Students" value={counts.student} hint="Admissions open in the next release" tone="bg-accent-tint text-warn" />
        <Stat icon={ScrollText} label="Recent events" value={events.length} hint="Latest audit entries" tone="bg-background text-muted" />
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
