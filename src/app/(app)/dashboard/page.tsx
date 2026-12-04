import { Suspense } from "react";
import type { Metadata } from "next";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { todayIST } from "@/lib/money";
import { narrow } from "@/server/scope";
import { can } from "@/lib/permissions";
import { BranchCollections, BranchDues, BranchKpis, BranchQueue, BranchToday } from "@/components/dashboards/branch";
import { OwnerBranches, OwnerKpis } from "@/components/dashboards/owner";
import { ActionBar, CollectFeesCta, PrimaryAction, RoleQuickLinks } from "@/components/dashboards/action-bar";
import { NeedsAttentionList } from "@/components/dashboards/attention";
import { CardSkeleton, Collapsible, TilesSkeleton } from "@/components/dashboards/parts";
import { nowMinIST, type DashCtx } from "@/components/dashboards/context";
import { AnalyticsMain, AnalyticsRest, RangePicker } from "@/components/dashboards/analytics";
import { parseRange } from "@/server/analytics";

export const metadata: Metadata = { title: "Dashboard" };
export const dynamic = "force-dynamic";

/**
 * Owner and branch-admin dashboards, in the de-slop order: action bar (one primary CTA), four KPIs, one real chart, a needs-attention list, a quick-links strip, then collapsed secondary sections.
 *  The page does no queries itself: every section is its own async component behind its own Suspense boundary, so the
 * header and skeletons paint at once and each block streams in as its own queries (all run in parallel) finish. No route-level loading.tsx on purpose (it would make the response stream with status 200 before notFound()/redirect() can run); the menu shows a client skeleton instead, see ui/nav-pending.tsx.
 */
export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  const range = parseRange((await searchParams).range);
  const user = await requirePath("/dashboard");
  const selected = await selectedBranchId();
  const ctx: DashCtx = { scope: narrow(scopeOf(user), selected), today: todayIST(), nowMin: nowMinIST() };
  const owner = user.role === "super_admin";
  const secondary = [
    ...(can(user.role, "students.manage") ? [{ href: "/students/new", label: "Add student" }] : []),
    ...(can(user.role, "announcements.manage") ? [{ href: "/announcements", label: "Post a notice" }] : []),
  ];
  const primary = can(user.role, "fees.collect") ? (
    <Suspense fallback={<PrimaryAction href="/fees/collect" label="Collect fees" />}>
      <CollectFeesCta ctx={ctx} />
    </Suspense>
  ) : undefined;
  return (
    <>
      <ActionBar secondary={secondary} primary={primary} />
      <div className="space-y-4" data-testid={owner ? "dash-owner" : "dash-branch"}>
        <Suspense fallback={<TilesSkeleton n={4} />}>{owner ? <OwnerKpis ctx={ctx} /> : <BranchKpis ctx={ctx} />}</Suspense>
        <div className="flex items-center justify-between gap-3">
          <h2 className="t-section">Collections</h2>
          <RangePicker path="/dashboard" range={range} />
        </div>
        <Suspense fallback={<CardSkeleton rows={4} label="Loading collections chart" />}>
          <AnalyticsMain scope={ctx.scope} range={range} />
        </Suspense>
        <Suspense fallback={<CardSkeleton rows={3} label="Loading what needs attention" />}>
          <NeedsAttentionList ctx={ctx} />
        </Suspense>
        <RoleQuickLinks role={user.role} />
        <div className="space-y-2">
          <Collapsible summary="More charts" count="attendance, dues ageing, admissions, batch fill, scores" testId="more-charts">
            <Suspense fallback={<CardSkeleton rows={3} label="Loading charts" />}>
              <AnalyticsRest scope={ctx.scope} range={range} />
            </Suspense>
          </Collapsible>
          {owner ? (
            <Collapsible summary="Branches compared" testId="branches-compared">
              <Suspense fallback={<CardSkeleton rows={3} label="Loading branches" />}>
                <OwnerBranches ctx={ctx} />
              </Suspense>
            </Collapsible>
          ) : (
            <>
              <Collapsible summary="Today's classes" testId="branch-today-section">
                <Suspense fallback={<CardSkeleton rows={5} label="Loading today's classes" />}>
                  <BranchToday ctx={ctx} />
                </Suspense>
              </Collapsible>
              <Collapsible summary="Overdue fees" count="top 6 students" testId="branch-dues-section">
                <Suspense fallback={<CardSkeleton rows={5} label="Loading overdue fees" />}>
                  <BranchDues ctx={ctx} />
                </Suspense>
              </Collapsible>
              <Collapsible summary="Queue and closures" testId="branch-queue-section">
                <Suspense fallback={<CardSkeleton rows={2} label="Loading queue" />}>
                  <BranchQueue ctx={ctx} />
                </Suspense>
              </Collapsible>
              <Collapsible summary="Recent collections" testId="branch-collections-section">
                <Suspense fallback={<CardSkeleton rows={3} label="Loading collections" />}>
                  <BranchCollections ctx={ctx} />
                </Suspense>
              </Collapsible>
            </>
          )}
        </div>
      </div>
    </>
  );
}
