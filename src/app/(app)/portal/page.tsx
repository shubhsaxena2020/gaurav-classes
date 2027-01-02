import type { Metadata } from "next";
import { Suspense } from "react";
import { HostClasses } from "@/components/live/host-classes";
import { redirect } from "next/navigation";
import { requirePath, scopeOf } from "@/lib/auth";
import { todayIST } from "@/lib/money";
import { ActionBar, MarkAttendanceCta, PrimaryAction, RoleQuickLinks } from "@/components/dashboards/action-bar";
import { CardSkeleton, TilesSkeleton } from "@/components/dashboards/parts";
import { DeferredSection } from "@/components/dashboards/deferred";
import { loadSection } from "@/components/dashboards/sections";
import { TeacherKpis, TeacherPending, TeacherToday } from "@/components/dashboards/teacher";
import { nowMinIST, type DashCtx } from "@/components/dashboards/context";

export const metadata: Metadata = { title: "Home" };
export const dynamic = "force-dynamic";

/** The teacher's dashboard. Students and parents have their own home (the zero-JavaScript page at /home). Every block streams in on its own. */
export default async function PortalPage({ searchParams }: { searchParams: Promise<{ section?: string }> }) {
  const params = await searchParams;
  const user = await requirePath("/portal");
  if (user.role === "student" || user.role === "parent") redirect("/home");
  const ctx: DashCtx = { scope: scopeOf(user), today: todayIST(), nowMin: nowMinIST() };
  return (
    <>
      <Suspense><HostClasses scope={ctx.scope} /></Suspense>
      <ActionBar
        secondary={[{ href: "/tests/new", label: "New test" }, { href: "/announcements", label: "Post a notice" }]}
        primary={
          <Suspense fallback={<PrimaryAction href="/attendance" label="Mark attendance" />}>
            <MarkAttendanceCta ctx={ctx} />
          </Suspense>
        }
      />
      <div className="space-y-4" data-testid="dash-teacher">
        <Suspense fallback={<TilesSkeleton n={4} />}>
          <TeacherKpis ctx={ctx} />
        </Suspense>
        <div className="stagger grid gap-4 xl:grid-cols-5">
          <div className="min-w-0 xl:col-span-3">
            <Suspense fallback={<CardSkeleton rows={4} label="Loading today's classes" />}>
              <TeacherToday ctx={ctx} />
            </Suspense>
          </div>
          <div className="min-w-0 xl:col-span-2">
            <Suspense fallback={<CardSkeleton rows={4} label="Loading pending work" />}>
              <TeacherPending ctx={ctx} />
            </Suspense>
          </div>
        </div>
        <RoleQuickLinks role={user.role} />
        <div className="space-y-2">
          {([
            ["batches", "My batches", "teacher-batches-section"],
            ["voices", "Student ratings and notice reach", "teacher-voices-section"],
          ] as const).map(([section, summary, testId]) => section === params.section
            ? <section key={section}><h2>{summary}</h2>{loadSection(section)}</section>
            : <DeferredSection key={section} {...{ section, summary, testId }} />)}
        </div>
      </div>
    </>
  );
}
