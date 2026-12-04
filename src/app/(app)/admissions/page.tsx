import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { listRequests } from "@/server/admissions";
import { recentStaffAdded } from "@/server/students";
import { narrow } from "@/server/scope";
import { timeAgo } from "@/lib/format";
import { RequestActions } from "@/components/academic-forms";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Admissions" };
export const dynamic = "force-dynamic";

export default async function AdmissionsPage() {
  const user = await requirePath("/admissions");
  const scope = narrow(scopeOf(user), await selectedBranchId());
  const db = await getDb();
  const [pending, recent, staffAdded] = await Promise.all([listRequests(db, scope, { status: "pending" }), listRequests(db, scope, { limit: 40 }), recentStaffAdded(db, scope, 10)]);
  const handled = recent.filter((x) => x.status !== "pending").slice(0, 10);
  return (
    <>
      <PageHeader title="Admission requests" subtitle="People who asked to join through the public form. Nothing is created until you approve." />
      <p className="mb-5 rounded-xl border border-line bg-surface px-4 py-3 text-sm" data-testid="admissions-note">
        Students added directly by staff are not requests, so they are not listed here; they are in{" "}
        <Link href="/students" className="font-bold text-brand underline">
          Students
        </Link>
        .
      </p>
      {!pending.length ? (
        <EmptyState title="Inbox is clear" body="New requests from the public admission form will appear here." />
      ) : (
        <ul className="space-y-4">
          {pending.map((r) => (
            <li key={r.id}>
              <Card className="p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-base font-extrabold">{r.name}</p>
                    <p className="tabular text-sm text-muted">
                      {r.phone}
                      {r.className ? ` · Class ${r.className}` : ""}
                      {r.school ? ` · ${r.school}` : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="brand">{r.branchName}</Badge>
                    <Badge>{r.batchName ?? "No batch chosen"}</Badge>
                    <span className="text-xs text-muted">{timeAgo(r.createdAt)}</span>
                  </div>
                </div>
                {(r.guardianName || r.guardianPhone) && (
                  <p className="mt-2 text-sm text-foreground/80">
                    Guardian: {r.guardianName || "-"} {r.guardianPhone && <span className="tabular text-muted">({r.guardianPhone})</span>}
                  </p>
                )}
                {r.message && <p className="mt-2 rounded-lg bg-background px-3 py-2 text-sm text-foreground/80">&ldquo;{r.message}&rdquo;</p>}
                {r.duplicates.length > 0 && (
                  <p role="status" className="mt-3 rounded-lg bg-accent-tint px-3 py-2 text-sm font-semibold text-warn">
                    This phone number already belongs to {r.duplicates.map((d) => d.name).join(", ")}. Link the request to them instead of creating a duplicate.
                  </p>
                )}
                <div className="mt-4 border-t border-line pt-4">
                  <RequestActions id={r.id} duplicates={r.duplicates} hasBatch={!!r.batchId} />
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {staffAdded.length > 0 && (
        <section aria-labelledby="staff-added" data-testid="staff-added">
          <h2 id="staff-added" className="mb-3 mt-10 text-base font-bold">
            Recently added by staff
          </h2>
          <Card className="divide-y divide-line">
            {staffAdded.map((r) => (
              <Link key={r.id} href={`/students/${r.id}`} className="flex items-center justify-between gap-3 px-5 py-3 text-sm hover:bg-background/60">
                <span className="font-semibold">{r.name}</span>
                <span className="text-muted">{r.branchName}</span>
                <span className="text-xs text-muted">{timeAgo(r.createdAt)}</span>
              </Link>
            ))}
          </Card>
        </section>
      )}
      {handled.length > 0 && (
        <>
          <h2 className="mb-3 mt-10 text-base font-bold">Recently handled</h2>
          <Card className="divide-y divide-line">
            {handled.map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                <span className="font-semibold">{r.name}</span>
                <span className="text-muted">{r.branchName}</span>
                {r.status === "approved" && r.studentId ? (
                  <Link href={`/students/${r.studentId}`} prefetch={false} className="text-xs font-semibold text-brand underline">
                    Open student and issue login
                  </Link>
                ) : (
                  <span />
                )}
                <Badge tone={r.status === "approved" ? "ok" : "neutral"}>{r.status}</Badge>
              </div>
            ))}
          </Card>
        </>
      )}
    </>
  );
}
