import { Suspense } from "react";
import type { Metadata } from "next";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { formatDate, todayIST } from "@/lib/money";
import { narrow } from "@/server/scope";
import { getDb } from "@/db";
import { eq } from "drizzle-orm";
import { branches } from "@/db/schema";
import { LinkButton, PageHeader } from "@/components/ui";
import { BranchCollections, BranchDues, BranchKpis, BranchQueue, BranchToday } from "@/components/dashboards/branch";
import { OwnerAlerts, OwnerBranches, OwnerKpis } from "@/components/dashboards/owner";
import { CardSkeleton, TilesSkeleton } from "@/components/dashboards/parts";
import { nowMinIST, type DashCtx } from "@/components/dashboards/context";
import { AnalyticsMore, AnalyticsTop, RangePicker } from "@/components/dashboards/analytics";
import { parseRange } from "@/server/analytics";

export const metadata: Metadata = { title: "Dashboard" };
export const dynamic = "force-dynamic";

/**
 * Owner and branch-admin dashboards. The page itself does no queries: every section is its own async component behind its own Suspense boundary, so the
 * header and skeletons paint at once and each block streams in as its own queries (all run in parallel) finish. No route-level loading.tsx on purpose (it would make the response stream with status 200 before notFound()/redirect() can run); the menu shows a client skeleton instead, see ui/nav-pending.tsx.
 */
export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  const range = parseRange((await searchParams).range);
  const user = await requirePath("/dashboard");
  const selected = await selectedBranchId();
  const ctx: DashCtx = { scope: narrow(scopeOf(user), selected), today: todayIST(), nowMin: nowMinIST() };
  const owner = user.role === "super_admin";
  const oneBranch = ctx.scope.branchIds.length === 1 ? (await (await getDb()).select({ name: branches.name }).from(branches).where(eq(branches.id, ctx.scope.branchIds[0])))[0]?.name : undefined;
  const first = user.name.split(" ")[0];
  return (
    <>
      <PageHeader
        title={`Good day, ${first}`}
        subtitle={`Overview of ${ctx.scope.all ? "all branches" : (oneBranch ?? `${ctx.scope.branchIds.length} branches`)}. ${formatDate(ctx.today)}`}
        actions={
          <>
            <LinkButton href="/fees/collect" variant="primary" size="sm">Collect fee</LinkButton>
            <LinkButton href="/students/new" variant="secondary" size="sm">Add student</LinkButton>
            <LinkButton href="/announcements" variant="secondary" size="sm">Post a notice</LinkButton>
          </>
        }
      />
      {owner ? (
        <div className="space-y-4" data-testid="dash-owner">
          <Suspense fallback={<TilesSkeleton n={6} />}>
            <OwnerKpis ctx={ctx} />
          </Suspense>
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-[family-name:var(--font-display)] text-base font-bold">Analytics</h2>
            <RangePicker path="/dashboard" range={range} />
          </div>
          <Suspense fallback={<div className="grid gap-3 lg:grid-cols-2"><CardSkeleton rows={3} label="Loading trends" /><CardSkeleton rows={3} className="max-lg:hidden" /></div>}>
            <AnalyticsTop scope={ctx.scope} range={range} />
          </Suspense>
          <Suspense fallback={<div className="grid gap-3 lg:grid-cols-2"><CardSkeleton rows={3} label="Loading charts" /><CardSkeleton rows={3} className="max-lg:hidden" /></div>}>
            <AnalyticsMore scope={ctx.scope} range={range} />
          </Suspense>
          <Suspense fallback={<div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"><CardSkeleton rows={3} label="Loading branches" /><CardSkeleton rows={3} className="max-md:hidden" /><CardSkeleton rows={3} className="max-xl:hidden" /></div>}>
            <OwnerBranches ctx={ctx} />
          </Suspense>
          <Suspense fallback={<div className="grid gap-4 lg:grid-cols-3"><CardSkeleton rows={3} label="Loading alerts" /><CardSkeleton rows={3} className="max-lg:hidden" /><CardSkeleton rows={3} className="max-lg:hidden" /></div>}>
            <OwnerAlerts ctx={ctx} />
          </Suspense>
        </div>
      ) : (
        <div className="space-y-4" data-testid="dash-branch">
          <Suspense fallback={<TilesSkeleton n={5} />}>
            <BranchKpis ctx={ctx} />
          </Suspense>
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-[family-name:var(--font-display)] text-base font-bold">Analytics</h2>
            <RangePicker path="/dashboard" range={range} />
          </div>
          <Suspense fallback={<div className="grid gap-3 lg:grid-cols-2"><CardSkeleton rows={3} label="Loading trends" /><CardSkeleton rows={3} className="max-lg:hidden" /></div>}>
            <AnalyticsTop scope={ctx.scope} range={range} />
          </Suspense>
          <Suspense fallback={<div className="grid gap-3 lg:grid-cols-2"><CardSkeleton rows={3} label="Loading charts" /><CardSkeleton rows={3} className="max-lg:hidden" /></div>}>
            <AnalyticsMore scope={ctx.scope} range={range} />
          </Suspense>
          <div className="grid gap-4 xl:grid-cols-5">
            <div className="min-w-0 xl:col-span-2">
              <Suspense fallback={<CardSkeleton rows={5} label="Loading today's classes" />}>
                <BranchToday ctx={ctx} />
              </Suspense>
            </div>
            <div className="min-w-0 xl:col-span-3">
              <Suspense fallback={<CardSkeleton rows={5} label="Loading overdue fees" />}>
                <BranchDues ctx={ctx} />
              </Suspense>
            </div>
          </div>
          <Suspense fallback={<div className="grid gap-4 lg:grid-cols-3"><CardSkeleton rows={2} label="Loading queue" /><CardSkeleton rows={2} className="max-lg:hidden" /><CardSkeleton rows={2} className="max-lg:hidden" /></div>}>
            <BranchQueue ctx={ctx} />
          </Suspense>
          <Suspense fallback={<CardSkeleton rows={3} label="Loading collections" />}>
            <BranchCollections ctx={ctx} />
          </Suspense>
        </div>
      )}
    </>
  );
}
