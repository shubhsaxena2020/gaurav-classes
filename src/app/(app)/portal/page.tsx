import type { Metadata } from "next";
import { Suspense } from "react";
import { HostClasses } from "@/components/live/host-classes";
import { redirect } from "next/navigation";
import { requirePath, scopeOf } from "@/lib/auth";
import { todayIST } from "@/lib/money";
import { ActionBar, MarkAttendanceCta, PrimaryAction, RoleQuickLinks } from "@/components/dashboards/action-bar";
import { CardSkeleton, Collapsible, TilesSkeleton } from "@/components/dashboards/parts";
import { TeacherBatches, TeacherKpis, TeacherPending, TeacherToday, TeacherVoices } from "@/components/dashboards/teacher";
import { nowMinIST, type DashCtx } from "@/components/dashboards/context";

export const metadata: Metadata = { title: "Home" };
export const dynamic = "force-dynamic";

/** The teacher's dashboard. Students and parents have their own home (the zero-JavaScript page at /home). Every block streams in on its own. */
export default async function PortalPage() {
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
          <Collapsible summary="My batches" testId="teacher-batches-section">
            <Suspense fallback={<CardSkeleton rows={4} label="Loading batches" />}>
              <TeacherBatches ctx={ctx} />
            </Suspense>
          </Collapsible>
          <Collapsible summary="Student ratings and notice reach" testId="teacher-voices-section">
            <Suspense fallback={<div className="grid gap-4 lg:grid-cols-2"><CardSkeleton rows={3} label="Loading ratings" /><CardSkeleton rows={3} className="max-lg:hidden" /></div>}>
              <TeacherVoices ctx={ctx} />
            </Suspense>
          </Collapsible>
        </div>
      </div>
    </>
  );
}
