import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { listBranches } from "@/server/branches";
import { getStaff } from "@/server/staff";
import { PasswordResetForm, StaffForm } from "@/components/forms";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Edit staff" };
export const dynamic = "force-dynamic";

export default async function EditStaffPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePath("/staff");
  if (!can(user.role, "staff.manage")) redirect("/forbidden");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const scope = scopeOf(user);
  const db = await getDb();
  const member = await getStaff(db, scope, id);
  if (!member || (!scope.all && member.role !== "teacher")) notFound();
  const branches = (await listBranches(db, scope, { includeInactive: false })).map((b) => ({ id: b.id, name: b.name }));
  return (
    <>
      <PageHeader title={`Edit ${member.name}`} />
      <div className="space-y-6">
        <StaffForm
          member={{ id: member.id, name: member.name, role: member.role as "branch_admin" | "teacher", phone: member.phone, email: member.email, branchIds: member.branches.map((b) => b.id) }}
          branches={branches}
          canPickAdmin={scope.all}
        />
        <PasswordResetForm id={member.id} />
      </div>
    </>
  );
}
