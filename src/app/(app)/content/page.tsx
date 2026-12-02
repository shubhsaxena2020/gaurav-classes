import type { Metadata } from "next";
import { ChevronRight } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { contentOverview } from "@/server/content";
import { narrow } from "@/server/scope";
import { Badge, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Content library" };
export const dynamic = "force-dynamic";

export default async function ContentPage() {
  const user = await requirePath("/content");
  const rows = await contentOverview(await getDb(), narrow(scopeOf(user), await selectedBranchId()));
  return (
    <>
      <PageHeader title="Content library" subtitle={user.role === "teacher" ? "Videos, notes and DPPs for the batches you teach." : "Videos, notes and DPPs per batch."} />
      {!rows.length ? (
        <EmptyState title="No batches" body={user.role === "teacher" ? "You are not assigned to any batch yet." : "Create a batch first."} />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {rows.map(({ batch, live, draft, scheduled }) => (
            <li key={batch.id}>
              <Card className="flex h-full flex-col gap-3 p-5">
                <div>
                  <h2 className="text-base font-bold">{batch.name}</h2>
                  <p className="text-xs text-muted">
                    {batch.programmeName} &middot; {batch.branchName}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Badge tone="ok">{live} live</Badge>
                  <Badge tone="neutral">{draft} draft</Badge>
                  <Badge tone="warn">{scheduled} scheduled</Badge>
                </div>
                <LinkButton href={`/content/${batch.id}`} className="mt-auto">
                  Open library <ChevronRight className="size-4" aria-hidden />
                </LinkButton>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
