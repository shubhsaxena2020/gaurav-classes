import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { addRemarkAction } from "@/actions/r3";
import { SimpleForm } from "@/components/r3-forms";
import { RemarkList } from "@/components/r3-lists";
import { ProgressView } from "@/components/r3-views";
import { LinkButton, PageHeader } from "@/components/ui";
import { requireViewer } from "@/lib/viewer";
import { studentContextById } from "@/server/access";
import { studentProgress } from "@/server/progress";
import { listRemarks } from "@/server/remarks";
import { staffStudent } from "@/server/student-access";

export const metadata: Metadata = { title: "Progress" };
export const dynamic = "force-dynamic";

/** Staff view of a student's progress (admins: their branches; a teacher: students of their own batches), with the remarks the caller may read. */
export default async function StaffProgressPage({ params }: { params: Promise<{ studentId: string }> }) {
  const { studentId } = await params;
  const { db, family, scope, user } = await requireViewer("/progress");
  if (family) redirect("/progress");
  const stu = scope ? await staffStudent(db, scope, studentId) : null;
  const ctx = stu ? await studentContextById(db, stu.id) : null;
  if (!scope || !stu || !ctx) notFound();
  const [p, remarks] = await Promise.all([studentProgress(db, ctx), listRemarks(db, scope, { studentId: stu.id, size: 30 })]);
  return (
    <>
      <PageHeader title="Progress" subtitle={`${stu.name}${stu.className ? ` · ${stu.className}` : ""}`} actions={<LinkButton href="/remarks" variant="secondary" size="sm">Remarks</LinkButton>} />
      <ProgressView p={p} />
      <section className="mt-6 space-y-3" aria-label="Remarks">
        <h2 className="text-base font-extrabold">Remarks</h2>
        {user.role === "teacher" && <SimpleForm action={addRemarkAction} submit="Save remark" hidden={{ studentId: stu.id }} fields={[{ name: "body", label: "New remark (visible to the parent and the admins)", type: "textarea", required: true, max: 500 }]} />}
        <RemarkList remarks={remarks.rows} showStudent={false} canRemove={user.role === "teacher" ? "own" : true} canEdit={user.role === "teacher"} empty="No remarks yet." />
      </section>
    </>
  );
}
