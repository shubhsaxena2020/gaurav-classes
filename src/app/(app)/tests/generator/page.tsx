import type { Metadata } from "next";
import { getDb } from "@/db";
import { removeSourceAction } from "@/actions/assistant";
import { requirePath, scopeOf } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";
import { workableBatches } from "@/server/access";
import { listSourceDocs } from "@/server/ai/testgen/bank";
import { listSwitches } from "@/server/ai/service";
import { GeneratorForm, SourceForm } from "@/components/generator-forms";
import { ActionForm, Badge, Button, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Test generator" };
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export default async function GeneratorPage() {
  const user = await requirePath("/tests");
  const scope = scopeOf(user);
  const db = await getDb();
  const [batches, switches, sources] = await Promise.all([workableBatches(db, scope), listSwitches(db, scope), listSourceDocs(db, scope)]);
  const on = (branchId: string) => !!switches.find((s) => s.branchId === branchId)?.features.test_generator;
  const branchIds = [...new Set(batches.map((b) => b.branchId))];
  const branches = branchIds.map((id) => ({ id, name: batches.find((b) => b.branchId === id)!.branchName }));
  const anyOn = batches.some((b) => on(b.branchId));
  return (
    <>
      <PageHeader title="Test generator" subtitle="Build a hard, exam-style test from your past papers and notes. The result is always a draft that you check and publish yourself." actions={<LinkButton href="/tests" variant="secondary">All tests</LinkButton>} />
      {!batches.length ? (
        <EmptyState title="No batches" body="You are not assigned to any batch yet." />
      ) : (
        <div className="space-y-6">
          {!anyOn && (
            <p role="status" data-testid="gen-off-notice" className="rounded-lg bg-warn-tint px-4 py-3 text-sm font-medium text-warn">
              The test generator is switched off. The owner or a centre admin can turn it on under AI settings.
            </p>
          )}
          <GeneratorForm batches={batches.map((b) => ({ id: b.id, name: b.name, branchName: b.branchName, aiOn: on(b.branchId) }))} />
          <SourceForm branches={branches} />
          <section>
            <h2 className="mb-2 text-base font-bold">Your paper bank</h2>
            {!sources.length ? (
              <EmptyState title="No papers yet" body="Upload past papers or notes above. Without them the test is written from the AI's general knowledge and every question is flagged for your check." />
            ) : (
              <Card className="divide-y divide-line" data-testid="source-list">
                {sources.map((s) => (
                  <div key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
                    <div className="min-w-0 flex-1 basis-56">
                      <p className="font-semibold">{s.title}</p>
                      <p className="text-xs text-muted">
                        {[s.exam, s.year, s.subjectName].filter(Boolean).join(" · ") || s.kind} &middot; {s.pageCount} pages &middot; {s.questions} questions found &middot; {formatDateTime(s.createdAt)}
                      </p>
                    </div>
                    {s.status === "ready" ? <Badge tone="ok">Ready</Badge> : <Badge tone="warn">{s.status === "no_text" ? "No text (scanned)" : s.status === "no_questions" ? "No questions found" : "Failed"}</Badge>}
                    <ActionForm action={removeSourceAction} success="Removed" confirm={{ title: "Remove this paper?", body: "Tests already made from it are not affected.", label: "Remove" }}>
                      <input type="hidden" name="id" value={s.id} />
                      <Button size="sm" variant="ghost" type="submit">
                        Remove
                      </Button>
                    </ActionForm>
                  </div>
                ))}
              </Card>
            )}
          </section>
        </div>
      )}
    </>
  );
}
