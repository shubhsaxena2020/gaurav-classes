import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { ClipboardList, Plus } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";
import { listTests } from "@/server/tests";
import { Badge, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Tests" };
export const dynamic = "force-dynamic";

const PHASE = { draft: ["neutral", "Draft (hidden)"], upcoming: ["brand", "Scheduled"], open: ["ok", "Open now"], closed: ["warn", "Closed"] } as const;

export default async function TestsPage() {
  const user = await requirePath("/tests");
  const rows = await listTests(await getDb(), scopeOf(user));
  return (
    <>
      <PageHeader
        title="Tests"
        subtitle="Build timed tests for your batches from the question bank, then publish the results."
        actions={
          <>
            <LinkButton href="/tests/generator" variant="secondary">
              Test generator
            </LinkButton>
            <LinkButton href="/tests/ai" variant="secondary">
              AI question drafts
            </LinkButton>
            <LinkButton href="/tests/bank" variant="secondary">
              Question bank
            </LinkButton>
            <LinkButton href="/tests/new">
              <Plus className="size-4" aria-hidden /> New test
            </LinkButton>
          </>
        }
      />
      {!rows.length ? (
        <EmptyState title="No tests yet" body="Add questions to the bank, then build your first test." action={<LinkButton href="/tests/new">New test</LinkButton>} />
      ) : (
        <Card className="divide-y divide-line overflow-hidden" data-testid="test-list">
          {rows.map((t) => {
            const [tone, label] = PHASE[t.phase];
            return (
              <div key={t.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-tint text-brand">
                  <ClipboardList className="size-5" aria-hidden />
                </span>
                <div className="min-w-0 flex-1 basis-60">
                  <Link href={`/tests/${t.id}`} prefetch={false} className="font-bold hover:text-brand">
                    {t.title}
                  </Link>
                  <p className="text-xs text-muted">
                    {t.batchName} ({t.branchName}) &middot; {t.questions} questions &middot; {t.durationMin} min &middot; {formatDateTime(t.startsAt)} to {formatDateTime(t.endsAt)}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={tone}>{label}</Badge>
                  {t.resultsPublished && <Badge tone="ok">Results published</Badge>}
                  <span className="tabular text-xs text-muted">
                    {t.submitted} submitted{t.inProgress ? `, ${t.inProgress} writing` : ""}
                  </span>
                </div>
              </div>
            );
          })}
        </Card>
      )}
    </>
  );
}
