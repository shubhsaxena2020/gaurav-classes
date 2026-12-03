import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { requirePath, scopeOf } from "@/lib/auth";
import { formatDate, todayIST } from "@/lib/money";
import { LinkButton, PageHeader } from "@/components/ui";
import { CardSkeleton, TilesSkeleton } from "@/components/dashboards/parts";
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
      <PageHeader
        title={`Welcome, ${user.name.split(" ")[0]}`}
        subtitle={formatDate(ctx.today)}
        actions={
          <>
            <LinkButton href="/attendance" variant="primary" size="sm">Attendance</LinkButton>
            <LinkButton href="/tests/new" variant="secondary" size="sm">New test</LinkButton>
            <LinkButton href="/announcements" variant="secondary" size="sm">Post a notice</LinkButton>
          </>
        }
      />
      <div className="space-y-6" data-testid="dash-teacher">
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
        <Suspense fallback={<CardSkeleton rows={4} label="Loading batches" />}>
          <TeacherBatches ctx={ctx} />
        </Suspense>
        <Suspense fallback={<div className="grid gap-4 lg:grid-cols-2"><CardSkeleton rows={3} label="Loading ratings" /><CardSkeleton rows={3} className="max-lg:hidden" /></div>}>
          <TeacherVoices ctx={ctx} />
        </Suspense>
      </div>
    </>
  );
}
