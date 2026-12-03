import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ChildSwitcher } from "@/components/child-switcher";
import { PrintButton } from "@/components/fees-nav";
import { StatementView } from "@/components/r3-views";
import { LinkButton, EmptyState, PageHeader } from "@/components/ui";
import { requireViewer } from "@/lib/viewer";
import { familyScopeOf, studentStatement } from "@/server/ledger";

export const metadata: Metadata = { title: "Fee statement" };
export const dynamic = "force-dynamic";

/** The fee statement of a student or parent: every charge, payment and refund with a running balance, the instalment schedule and a printable receipt for each payment. */
export default async function StatementPage() {
  const { user, db, family } = await requireViewer("/statement");
  if (!family) redirect("/fees");
  if (!family.ctx) return <EmptyState title="Nothing to show" body="No student is linked to this login yet." />;
  const s = await studentStatement(db, familyScopeOf(family.ctx, user.id), family.ctx.studentId);
  return (
    <>
      <ChildSwitcher kids={family.kids} selectedId={family.ctx.studentId} label="Child" />
      <PageHeader title="Fee statement" subtitle={family.ctx.name} actions={<><PrintButton label="Print" /><LinkButton href="/api/r3/export?kind=ledger" variant="secondary" size="sm" prefetch={false}>Download CSV</LinkButton></>} />
      {s ? <StatementView s={s} receiptHref={(id) => `/statement/receipt/${id}`} /> : <EmptyState title="No fee entries yet" />}
    </>
  );
}
