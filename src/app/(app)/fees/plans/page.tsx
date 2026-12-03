import type { Metadata } from "next";
import { Plus } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { formatINR } from "@/lib/money";
import { listFeePlans } from "@/server/fees";
import { inScope } from "@/server/scope";
import { togglePlanAction } from "@/actions/fees";
import { ActionForm, Badge, Button, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Fee plans" };
export const dynamic = "force-dynamic";

export default async function PlansPage() {
  const user = await requirePath("/fees");
  const scope = scopeOf(user);
  const picked = await selectedBranchId();
  const branchId = picked && inScope(scope, picked) ? picked : undefined;
  const plans = await listFeePlans(await getDb(), scope, { branchId });
  const manage = can(user.role, "fees.manage");
  return (
    <>
      <PageHeader
        title="Fee plans"
        subtitle="A plan sets the total, how many instalments and when they fall due. Students get a copy when enrolled."
        actions={
          manage && (
            <LinkButton href="/fees/plans/new">
              <Plus className="size-4" aria-hidden /> New plan
            </LinkButton>
          )
        }
      />
      {!plans.length ? (
        <EmptyState title="No fee plans yet" body="Create a plan for each course so enrolling a student sets their fee in one step." />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {plans.map((p) => (
            <Card key={p.id} className="p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-base font-bold">{p.name}</p>
                  <p className="text-xs text-muted">{p.branchName}</p>
                </div>
                <Badge tone={p.active ? "ok" : "neutral"}>{p.active ? "Active" : "Off"}</Badge>
              </div>
              <p className="tabular mt-3 text-3xl font-extrabold tracking-tight">{formatINR(p.totalPaise)}</p>
              <p className="mt-1 text-sm text-muted">
                {p.instalments} instalment{p.instalments > 1 ? "s" : ""}, first due {p.firstDueDays === 0 ? "on joining" : `${p.firstDueDays} days after joining`}
                {p.instalments > 1 ? `, then every ${p.gapDays} days` : ""}
              </p>
              <p className="mt-1 text-xs text-muted">{p.gstPercent > 0 ? `GST ${p.gstPercent}% added on top` : "GST off"}</p>
              {manage && (
                <div className="mt-4 flex gap-2">
                  <LinkButton href={`/fees/plans/${p.id}`} variant="secondary" size="sm">
                    Edit
                  </LinkButton>
                  <ActionForm action={togglePlanAction} success="Fee plan updated">
                    <input type="hidden" name="id" value={p.id} />
                    <input type="hidden" name="active" value={p.active ? "0" : "1"} />
                    <Button type="submit" variant="ghost" size="sm">
                      {p.active ? "Switch off" : "Switch on"}
                    </Button>
                  </ActionForm>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
