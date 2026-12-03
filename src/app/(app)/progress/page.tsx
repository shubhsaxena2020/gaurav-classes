import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ChildSwitcher } from "@/components/child-switcher";
import { ProgressView } from "@/components/r3-views";
import { RemarkList } from "@/components/r3-lists";
import { EmptyState, PageHeader } from "@/components/ui";
import { requireViewer } from "@/lib/viewer";
import { studentProgress } from "@/server/progress";
import { familyRemarks } from "@/server/remarks";

export const metadata: Metadata = { title: "Progress" };
export const dynamic = "force-dynamic";

/** Score history per subject with the attendance trend. A parent also sees the teachers' remarks about their child (the student does not). */
export default async function ProgressPage() {
  const { user, db, family } = await requireViewer("/progress");
  if (!family) redirect("/remarks");
  if (!family.ctx) return <EmptyState title="Nothing to show" body="No student is linked to this login yet." />;
  const [p, remarks] = await Promise.all([studentProgress(db, family.ctx), familyRemarks(db, family.ctx, user.role as "student" | "parent")]);
  return (
    <>
      <ChildSwitcher kids={family.kids} selectedId={family.ctx.studentId} label="Child" />
      <PageHeader title="Progress" subtitle={family.ctx.name} />
      <ProgressView p={p} />
      {user.role === "parent" && (
        <section className="mt-6" aria-label="Teacher remarks">
          <h2 className="mb-2 text-base font-extrabold">Teacher remarks</h2>
          <RemarkList remarks={remarks} showStudent={false} canRemove={false} empty="No remarks from teachers yet." />
        </section>
      )}
    </>
  );
}
