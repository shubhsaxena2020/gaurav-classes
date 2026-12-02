import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { getBranch } from "@/server/branches";
import { BranchForm } from "@/components/forms";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Edit branch" };
export const dynamic = "force-dynamic";

export default async function EditBranchPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePath("/branches");
  if (!can(user.role, "branches.manage")) redirect("/forbidden");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const branch = await getBranch(await getDb(), scopeOf(user), id);
  if (!branch) notFound();
  return (
    <>
      <PageHeader title={`Edit ${branch.name}`} />
      <BranchForm branch={branch} />
    </>
  );
}
