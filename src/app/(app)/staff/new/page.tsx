import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { listBranches } from "@/server/branches";
import { StaffForm } from "@/components/forms";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Add staff" };
export const dynamic = "force-dynamic";

export default async function NewStaffPage() {
  const user = await requirePath("/staff");
  if (!can(user.role, "staff.manage")) redirect("/forbidden");
  const scope = scopeOf(user);
  const branches = (await listBranches(await getDb(), scope, { includeInactive: false })).map((b) => ({ id: b.id, name: b.name }));
  return (
    <>
      <PageHeader title="Add staff" subtitle="Create a sign-in for a teacher or branch admin." />
      <StaffForm branches={branches} canPickAdmin={scope.all} />
    </>
  );
}
