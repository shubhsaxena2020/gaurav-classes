import { Suspense } from "react";
import type { Metadata } from "next";
import { requirePath, scopeOf } from "@/lib/auth";
import { HostClasses } from "@/components/live/host-classes";
import { FeedRefresh } from "@/components/live/feed";
import { liveFeed } from "@/server/live-events";
import { getDb } from "@/db";
import { todayIST } from "@/lib/money";
import { can } from "@/lib/permissions";
import { BranchKpis, BranchToday } from "@/components/dashboards/branch";
import { OwnerKpis } from "@/components/dashboards/owner";
import { ActionBar, CollectFeesCta, PrimaryAction, RoleQuickLinks } from "@/components/dashboards/action-bar";
import { NeedsAttentionList } from "@/components/dashboards/attention";
import { CardSkeleton, TilesSkeleton } from "@/components/dashboards/parts";
import { nowMinIST, type DashCtx } from "@/components/dashboards/context";
import { DeferredSection } from "@/components/dashboards/deferred";
import { loadSection } from "@/components/dashboards/sections";
import { AnalyticsMain } from "@/components/dashboards/analytics";
import { parseRange } from "@/server/analytics";

export const metadata: Metadata = { title: "Dashboard" };
export const dynamic = "force-dynamic";

/**
 * Owner and branch-admin dashboards, in the de-slop order: action bar (one primary CTA), four KPIs, one real chart, a needs-attention list, a quick-links strip, then collapsed secondary sections.
 *  The page does no queries itself: every section is its own async component behind its own Suspense boundary, so the
 * header and skeletons paint at once and each block streams in as its own queries (all run in parallel) finish. No route-level loading.tsx on purpose (it would make the response stream with status 200 before notFound()/redirect() can run); the menu shows a client skeleton instead, see ui/nav-pending.tsx.
 */
export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ range?: string; section?: string }> }) {
  const params = await searchParams;
  const range = parseRange(params.range);
  const user = await requirePath("/dashboard");
  const ctx: DashCtx = { scope: scopeOf(user), today: todayIST(), nowMin: nowMinIST() };
  const owner = user.role === "super_admin";
  const secondary = [
    ...(owner ? [{ href: "/brief", label: "Daily brief" }] : []),
    ...(can(user.role, "students.manage") ? [{ href: "/students/new", label: "Add student" }] : []),
    ...(!owner && can(user.role, "announcements.manage") ? [{ href: "/announcements", label: "Post a notice" }] : []),
  ];
  const primary = can(user.role, "fees.collect") ? (
    <Suspense fallback={<PrimaryAction href="/fees/collect" label="Collect fees" />}>
      <CollectFeesCta ctx={ctx} />
    </Suspense>
  ) : undefined;
  return (
    <>
      <FeedRefresh cursor={(await liveFeed(await getDb(), ctx.scope))[0]?.id ?? 0} />
      <Suspense><HostClasses scope={ctx.scope} /></Suspense>
      <ActionBar secondary={secondary} primary={primary} />
      <div className="space-y-4" data-testid={owner ? "dash-owner" : "dash-branch"}>
        <Suspense fallback={<TilesSkeleton n={4} />}>{owner ? <OwnerKpis ctx={ctx} /> : <BranchKpis ctx={ctx} />}</Suspense>
        <Suspense fallback={<CardSkeleton rows={1} label="Loading today's classes" />}>
          <BranchToday ctx={ctx} />
        </Suspense>
        <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Suspense fallback={<CardSkeleton rows={4} label="Loading collections chart" />}>
            <AnalyticsMain ctx={ctx} range={range} />
          </Suspense>
          <Suspense fallback={<CardSkeleton rows={3} label="Loading what needs attention" />}>
            <NeedsAttentionList ctx={ctx} />
          </Suspense>
        </div>
        <RoleQuickLinks role={user.role} />
        <div className="space-y-2">
          {([
            ["charts", "More charts", "more-charts", "attendance, dues ageing, admissions, batch fill, scores"],
            ["dues", "Overdue fees", "branch-dues-section", "top 6 students"],
            ["queue", "Queue and closures", "branch-queue-section"],
            ["collections", "Recent collections", "branch-collections-section"],
          ] as const).map(([section, summary, testId, count]) => section === params.section
            ? <section key={section}><h2>{summary}</h2>{loadSection(section, range)}</section>
            : <DeferredSection key={section + range} {...{ section, summary, testId, count, range }} />)}
        </div>
      </div>
    </>
  );
}
