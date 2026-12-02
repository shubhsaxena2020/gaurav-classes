import type { Metadata } from "next";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { inScope } from "@/server/scope";
import { listAudit } from "@/server/audit-queries";
import { listBranches } from "@/server/branches";
import { actionLabel, formatDateTime } from "@/lib/format";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Audit log" };
export const dynamic = "force-dynamic";

export default async function AuditPage() {
  const user = await requirePath("/audit");
  const scope = scopeOf(user);
  const picked = await selectedBranchId();
  const branchId = picked && inScope(scope, picked) ? picked : undefined;
  const db = await getDb();
  const [events, branches] = await Promise.all([listAudit(db, scope, { branchId, limit: 200 }), listBranches(db, scope)]);
  const names = new Map(branches.map((b) => [b.id, b.name]));
  return (
    <>
      <PageHeader title="Audit log" subtitle="Who did what, and when. Entries are append-only and hold no personal data." />
      {!events.length ? (
        <EmptyState title="No events in this view" />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-left text-sm">
              <thead className="bg-background text-xs font-bold uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-5 py-3">When</th>
                  <th className="px-5 py-3">Event</th>
                  <th className="px-5 py-3">By</th>
                  <th className="px-5 py-3">Branch</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {events.map((e) => (
                  <tr key={e.id} className="hover:bg-background/60">
                    <td className="tabular whitespace-nowrap px-5 py-3 text-muted">{formatDateTime(e.createdAt)}</td>
                    <td className="px-5 py-3 font-semibold">{actionLabel(e.action)}</td>
                    <td className="px-5 py-3">{e.userName || <span className="text-muted">System</span>}</td>
                    <td className="px-5 py-3">{e.branchId ? <Badge>{names.get(e.branchId) ?? "Branch"}</Badge> : <span className="text-muted">Global</span>}</td>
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
