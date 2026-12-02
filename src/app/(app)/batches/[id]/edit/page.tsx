import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { listBranches } from "@/server/branches";
import { getBatch, listProgrammes } from "@/server/academic";
import { listFeePlans } from "@/server/fees";
import { loadTeachers } from "@/server/teachers";
import { BatchForm } from "@/components/academic-forms";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Edit batch" };
export const dynamic = "force-dynamic";

export default async function EditBatchPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePath("/batches");
  if (!can(user.role, "batches.manage")) redirect("/forbidden");
  const { id } = await params;
  const scope = scopeOf(user);
  const db = await getDb();
  const batch = /^[0-9a-f-]{36}$/i.test(id) ? await getBatch(db, scope, id) : null;
  if (!batch) notFound();
  const [branches, programmes, plans] = await Promise.all([listBranches(db, scope), listProgrammes(db, scope), listFeePlans(db, scope, { branchId: batch.branchId })]);
  const teachers = await loadTeachers(db, scope, [batch.branchId]);
  return (
    <>
      <PageHeader title={`Edit ${batch.name}`} />
      <BatchForm
        batch={{ ...batch, teacherIds: batch.teachers.map((t) => t.id) }}
        branches={branches.map((b) => ({ id: b.id, name: b.name }))}
        programmes={programmes.filter((p) => p.active || p.id === batch.programmeId).map((p) => ({ id: p.id, name: p.name }))}
        teachers={teachers}
        plans={plans.filter((p) => p.active || p.id === batch.feePlanId).map((p) => ({ id: p.id, name: p.name, branchId: p.branchId }))}
      />
    </>
  );
}
