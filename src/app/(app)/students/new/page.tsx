import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { listBranches } from "@/server/branches";
import { inScope } from "@/server/scope";
import { StudentForm } from "@/components/academic-forms";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Add student" };
export const dynamic = "force-dynamic";

export default async function NewStudentPage() {
  const user = await requirePath("/students");
  if (!can(user.role, "students.manage")) redirect("/forbidden");
  const scope = scopeOf(user);
  const [branches, picked] = await Promise.all([listBranches(await getDb(), scope, { includeInactive: false }), selectedBranchId()]);
  return (
    <>
      <PageHeader title="Add student" subtitle="You can enrol them in a batch right after saving." />
      <StudentForm branches={branches.map((b) => ({ id: b.id, name: b.name }))} defaultBranchId={picked && inScope(scope, picked) ? picked : undefined} />
    </>
  );
}
