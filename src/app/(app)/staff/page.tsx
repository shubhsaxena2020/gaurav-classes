import type { Metadata } from "next";
import { Plus } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { can, ROLE_LABEL } from "@/lib/permissions";
import { listStaff } from "@/server/staff";
import { inScope } from "@/server/scope";
import { toggleStaffAction } from "@/actions/admin";
import { ActionForm, Badge, Button, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Staff" };
export const dynamic = "force-dynamic";

export default async function StaffPage() {
  const user = await requirePath("/staff");
  const scope = scopeOf(user);
  const picked = await selectedBranchId();
  const branchId = picked && inScope(scope, picked) ? picked : undefined;
  const staff = await listStaff(await getDb(), scope, { branchId });
  const manage = can(user.role, "staff.manage");
  const canEditRow = (role: string) => manage && (scope.all || role === "teacher");
  return (
    <>
      <PageHeader
        title="Staff"
        subtitle="Branch admins and teachers, with the branches they work in."
        actions={
          manage && (
            <LinkButton href="/staff/new">
              <Plus className="size-4" aria-hidden /> Add staff
            </LinkButton>
          )
        }
      />
      {!staff.length ? (
        <EmptyState title="No staff in this view" body="Add a teacher or branch admin, or switch the branch in the header." />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-left text-sm">
              <thead className="bg-background text-xs font-bold uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-5 py-3">Name</th>
                  <th className="px-5 py-3">Role</th>
                  <th className="px-5 py-3">Branches</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {staff.map((s) => {
                  return (
                    <tr key={s.id} className="hover:bg-background/60">
                      <td className="px-5 py-4">
                        <p className="font-bold">{s.name}</p>
                        <p className="tabular text-xs text-muted">{s.phone}</p>
                      </td>
                      <td className="px-5 py-4">
                        <Badge tone={s.role === "branch_admin" ? "brand" : "neutral"}>{ROLE_LABEL[s.role]}</Badge>
                      </td>
                      <td className="px-5 py-4">
                        <div className="flex flex-wrap gap-1.5">
                          {s.branches.map((b) => (
                            <span key={b.id} className="rounded-md bg-background px-2 py-0.5 text-xs font-semibold text-muted ring-1 ring-inset ring-line">
                              {b.name}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-5 py-4">
                        {s.locked ? <Badge tone="warn">Locked</Badge> : <Badge tone={s.active ? "ok" : "neutral"}>{s.active ? "Active" : "Inactive"}</Badge>}
                      </td>
                      <td className="px-5 py-4">
                        {canEditRow(s.role) && (
                          <div className="flex justify-end gap-2">
                            <LinkButton href={`/staff/${s.id}`} variant="secondary" size="sm">
                              Edit
                            </LinkButton>
                            {s.id !== user.id && (
                              <ActionForm action={toggleStaffAction} success="Staff member updated">
                                <input type="hidden" name="id" value={s.id} />
                                <input type="hidden" name="active" value={s.active ? "0" : "1"} />
                                <Button type="submit" variant="ghost" size="sm">
                                  {s.active ? "Deactivate" : "Activate"}
                                </Button>
                              </ActionForm>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}
