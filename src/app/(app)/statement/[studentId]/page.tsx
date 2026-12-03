import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PrintButton } from "@/components/fees-nav";
import { StatementView } from "@/components/r3-views";
import { LinkButton, PageHeader } from "@/components/ui";
import { requireViewer } from "@/lib/viewer";
import { studentStatement } from "@/server/ledger";

export const metadata: Metadata = { title: "Fee statement" };
export const dynamic = "force-dynamic";

/** Staff view of the same statement (admins, for any student of their branches). A student or parent is sent to their own. */
export default async function StaffStatementPage({ params }: { params: Promise<{ studentId: string }> }) {
  const { studentId } = await params;
  const { db, family, scope, user } = await requireViewer("/statement");
  if (family) redirect("/statement");
  if (!scope || user.role === "teacher") notFound();
  const s = await studentStatement(db, scope, studentId);
  if (!s) notFound();
  return (
    <>
      <PageHeader title="Fee statement" subtitle={s.studentName} actions={<><PrintButton label="Print" /><LinkButton href={`/api/r3/export?kind=ledger&student=${studentId}`} variant="secondary" size="sm" prefetch={false}>Download CSV</LinkButton><LinkButton href={`/students/${studentId}`} variant="secondary" size="sm">Student</LinkButton></>} />
      <StatementView s={s} receiptHref={(id) => `/receipts/${id}`} />
    </>
  );
}
