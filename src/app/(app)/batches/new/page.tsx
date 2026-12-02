import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { listBranches } from "@/server/branches";
import { listProgrammes } from "@/server/academic";
import { inScope } from "@/server/scope";
import { loadTeachers } from "@/server/teachers";
import { BatchForm } from "@/components/academic-forms";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "New batch" };
export const dynamic = "force-dynamic";

export default async function NewBatchPage() {
  const user = await requirePath("/batches");
  if (!can(user.role, "batches.manage")) redirect("/forbidden");
  const scope = scopeOf(user);
  const db = await getDb();
  const [branches, programmes, picked] = await Promise.all([listBranches(db, scope, { includeInactive: false }), listProgrammes(db, scope, { includeInactive: false }), selectedBranchId()]);
  const teachers = await loadTeachers(db, scope, branches.map((b) => b.id));
  const { listFeePlans } = await import("@/server/fees");
  const plans = (await listFeePlans(db, scope)).filter((p) => p.active);
  return (
    <>
      <PageHeader title="New batch" subtitle="A batch is a class group in one branch, with its own timing, seats and teachers." />
      <BatchForm
        branches={branches.map((b) => ({ id: b.id, name: b.name }))}
        programmes={programmes.map((p) => ({ id: p.id, name: p.name }))}
        teachers={teachers}
        plans={plans.map((p) => ({ id: p.id, name: p.name, branchId: p.branchId }))}
        defaultBranchId={picked && inScope(scope, picked) ? picked : undefined}
      />
    </>
  );
}
