import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requirePath } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { BranchForm } from "@/components/forms";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "New branch" };

export default async function NewBranchPage() {
  const user = await requirePath("/branches");
  if (!can(user.role, "branches.manage")) redirect("/forbidden");
  return (
    <>
      <PageHeader title="New branch" subtitle="Add a centre location." />
      <BranchForm />
    </>
  );
}
