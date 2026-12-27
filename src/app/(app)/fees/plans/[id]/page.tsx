import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { paiseToInput } from "@/lib/money";
import { listBranches } from "@/server/branches";
import { getFeePlan } from "@/server/fees";
import { PlanForm } from "@/components/fees-forms";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Edit fee plan" };
export const dynamic = "force-dynamic";

export default async function EditPlanPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePath("/fees");
  if (!can(user.role, "fees.manage")) redirect("/forbidden");
  const { id } = await params;
  const scope = scopeOf(user);
  const db = await getDb();
  const plan = await getFeePlan(db, scope, id);
  if (!plan) notFound();
  const branches = await listBranches(db, scope);
  return (
    <>
      <PageHeader title={`Edit ${plan.name}`} />
      <PlanForm
        plan={{ id: plan.id, branchId: plan.branchId, name: plan.name, totalRupees: paiseToInput(plan.totalPaise), instalments: plan.instalments, firstDueDays: plan.firstDueDays, gapDays: plan.gapDays, gstPercent: plan.gstPercent }}
        branches={branches.map((b) => ({ id: b.id, name: b.name, gstEnabled: !!b.gstin }))}
      />
    </>
  );
}
