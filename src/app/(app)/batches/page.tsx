import type { Metadata } from "next";
import Link from "next/link";
import { Clock, Plus, Users } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { listBatches } from "@/server/academic";
import { inScope } from "@/server/scope";
import { Badge, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Batches" };
export const dynamic = "force-dynamic";

export default async function BatchesPage() {
  const user = await requirePath("/batches");
  const scope = scopeOf(user);
  const picked = await selectedBranchId();
  const branchId = picked && inScope(scope, picked) ? picked : undefined;
  const batches = await listBatches(await getDb(), scope, { branchId });
  const manage = can(user.role, "batches.manage");
  return (
    <>
      <PageHeader
        title="Batches"
        subtitle="Every batch belongs to one branch. Seats fill as students are enrolled."
        actions={
          manage && (
            <LinkButton href="/batches/new">
              <Plus className="size-4" aria-hidden /> New batch
            </LinkButton>
          )
        }
      />
      {!batches.length ? (
        <EmptyState title="No batches in this view" body="Create a batch to start taking admissions, or switch the branch in the header." />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {batches.map((b) => {
            const pct = Math.min(100, Math.round((b.enrolled / b.capacity) * 100));
            return (
              <Link key={b.id} href={`/batches/${b.id}`} prefetch={false} className="group block">
                <Card className="h-full p-5 transition-shadow group-hover:shadow-md">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-base font-bold group-hover:text-brand">{b.name}</p>
                      <p className="truncate text-sm text-muted">{b.programmeName}</p>
                    </div>
                    <Badge tone={b.active ? "ok" : "neutral"}>{b.active ? "Open" : "Closed"}</Badge>
                  </div>
                  <p className="mt-3 flex items-center gap-1.5 text-xs text-muted">
                    <Clock className="size-3.5" aria-hidden /> {b.timing || "Timing not set"}
                  </p>
                  <div className="mt-4">
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span className="flex items-center gap-1.5 text-foreground">
                        <Users className="size-3.5 text-muted" aria-hidden />
                        {b.enrolled} / {b.capacity} seats
                      </span>
                      <span className="text-muted">{b.branchName}</span>
                    </div>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-background" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Seats filled">
                      <div className={pct >= 100 ? "h-full bg-bad" : pct >= 85 ? "h-full bg-accent" : "h-full bg-brand"} style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                  <p className="mt-3 truncate text-xs text-muted">{b.teachers.length ? b.teachers.map((t) => t.name).join(", ") : "No teacher assigned"}</p>
                </Card>
              </Link>
            );
          })}
        </div>
      )}
    </>
  );
}
