import type { Metadata } from "next";
import { Plus } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { listBranches } from "@/server/branches";
import { toggleBranchAction } from "@/actions/admin";
import { ActionForm, Badge, Button, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Branches" };
export const dynamic = "force-dynamic";

export default async function BranchesPage() {
  const user = await requirePath("/branches");
  const manage = can(user.role, "branches.manage");
  const branches = await listBranches(await getDb(), scopeOf(user));
  return (
    <>
      <PageHeader
        title="Branches"
        subtitle={manage ? "Every centre location, its contact details and receipt numbering." : "Your branch details. Ask the super admin to change them."}
        actions={
          manage && (
            <LinkButton href="/branches/new">
              <Plus className="size-4" aria-hidden /> New branch
            </LinkButton>
          )
        }
      />
      {!branches.length ? (
        <EmptyState title="No branches yet" body="Create the first branch to start adding staff and batches." />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-left text-sm">
              <thead className="bg-background text-xs font-bold uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-5 py-3">Branch</th>
                  <th className="px-5 py-3">Phone</th>
                  <th className="px-5 py-3">Receipt prefix</th>
                  <th className="px-5 py-3 text-right">Staff</th>
                  <th className="px-5 py-3">Status</th>
                  {manage && <th className="px-5 py-3 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {branches.map((b) => (
                  <tr key={b.id} className="hover:bg-background/60">
                    <td className="px-5 py-4">
                      <div className="flex items-center gap-3">
                        <span className="grid size-9 place-items-center rounded-lg bg-brand-tint text-xs font-bold text-brand">{b.code}</span>
                        <div>
                          <p className="font-bold">{b.name}</p>
                          <p className="max-w-xs truncate text-xs text-muted">{b.address || "No address yet"}</p>
                        </div>
                      </div>
                    </td>
                    <td className="tabular px-5 py-4 text-muted">{b.phone || "-"}</td>
                    <td className="tabular px-5 py-4 font-semibold">{b.receiptPrefix || "-"}</td>
                    <td className="tabular px-5 py-4 text-right font-bold">{b.staffCount}</td>
                    <td className="px-5 py-4">
                      <Badge tone={b.active ? "ok" : "neutral"}>{b.active ? "Active" : "Inactive"}</Badge>
                    </td>
                    {manage && (
                      <td className="px-5 py-4">
                        <div className="flex justify-end gap-2">
                          <LinkButton href={`/branches/${b.id}`} variant="secondary" size="sm">
                            Edit
                          </LinkButton>
                          <ActionForm action={toggleBranchAction} success="Branch updated">
                            <input type="hidden" name="id" value={b.id} />
                            <input type="hidden" name="active" value={b.active ? "0" : "1"} />
                            <Button type="submit" variant="ghost" size="sm">
                              {b.active ? "Deactivate" : "Activate"}
                            </Button>
                          </ActionForm>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}
