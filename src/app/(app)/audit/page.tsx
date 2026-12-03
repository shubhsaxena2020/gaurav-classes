import type { Metadata } from "next";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { inScope } from "@/server/scope";
import { listAudit } from "@/server/audit-queries";
import { listBranches } from "@/server/branches";
import { actionLabel, formatDateTime } from "@/lib/format";
import { Badge, EmptyState, PageHeader } from "@/components/ui";
import { Table, Td, Th } from "@/components/ui/table";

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
        <Table>
          <thead>
            <tr>
              <Th>When</Th>
              <Th>Event</Th>
              <Th>By</Th>
              <Th>Branch</Th>
            </tr>
          </thead>
          <tbody>
            {events.map((e) => (
              <tr key={e.id} className="hover:bg-surface-2">
                <Td label="When" className="tabular whitespace-nowrap text-muted">{formatDateTime(e.createdAt)}</Td>
                <Td label="Event" className="font-semibold">{actionLabel(e.action)}</Td>
                <Td label="By">{e.userName || <span className="text-muted">System</span>}</Td>
                <Td label="Branch">{e.branchId ? <Badge>{names.get(e.branchId) ?? "Branch"}</Badge> : <span className="text-muted">Global</span>}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}
