import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { listBranches } from "@/server/branches";
import { PlanForm } from "@/components/fees-forms";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "New fee plan" };
export const dynamic = "force-dynamic";

export default async function NewPlanPage() {
  const user = await requirePath("/fees");
  if (!can(user.role, "fees.manage")) redirect("/forbidden");
  const scope = scopeOf(user);
  const branches = await listBranches(await getDb(), scope, { includeInactive: false });
  return (
    <>
      <PageHeader title="New fee plan" />
      <PlanForm branches={branches.map((b) => ({ id: b.id, name: b.name, gstEnabled: !!b.gstin }))} />
    </>
  );
}
