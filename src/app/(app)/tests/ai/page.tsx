import type { Metadata } from "next";
import { Check, X } from "lucide-react";
import { getDb } from "@/db";
import { approveDraftAction, rejectDraftAction } from "@/actions/comms";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { workableBatches } from "@/server/access";
import { listDrafts } from "@/server/ai/mcq";
import { providerFromEnv } from "@/server/ai/provider";
import { listSwitches } from "@/server/ai/service";
import { narrow } from "@/server/scope";
import { listBankSubjects } from "@/server/tests";
import { McqGenerateForm } from "@/components/comms-forms";
import { ActionForm, Badge, Button, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "AI question drafts" };
export const dynamic = "force-dynamic";

export default async function AiDraftsPage() {
  const user = await requirePath("/tests");
  const scope = narrow(scopeOf(user), await selectedBranchId());
  const db = await getDb();
  const [batches, subjects, switches, drafts, history] = await Promise.all([workableBatches(db, scope), listBankSubjects(db), listSwitches(db, scope), listDrafts(db, scope, { status: "draft" }), listDrafts(db, scope, { limit: 10 })]);
  const on = (branchId: string) => !!switches.find((s) => s.branchId === branchId)?.features.mcq_generator;
  const anyOn = batches.some((b) => on(b.branchId));
  const done = history.filter((d) => d.status !== "draft");
  return (
    <>
      <PageHeader title="AI question drafts" subtitle="Drafts never go live by themselves. Approve a question to add it to the bank, where you can put it in a test." actions={<LinkButton href="/tests/bank" variant="secondary">Question bank</LinkButton>} />
      {!batches.length ? (
        <EmptyState title="No batches" body="You are not assigned to any batch yet." />
      ) : (
        <div className="space-y-6">
          {!anyOn && (
            <p role="status" data-testid="ai-off-notice" className="rounded-lg bg-warn-tint px-4 py-3 text-sm font-medium text-warn">
              AI helpers are switched off for your branch. The owner or a branch admin can turn on the question generator under AI settings.
            </p>
          )}
          <McqGenerateForm batches={batches.map((b) => ({ id: b.id, name: b.name, branchName: b.branchName, aiOn: on(b.branchId) }))} subjects={subjects} providerName={providerFromEnv().name} />
          <section>
            <h2 className="mb-2 flex items-center gap-2 text-base font-bold">
              Waiting for your approval <Badge tone={drafts.length ? "warn" : "neutral"}>{drafts.length}</Badge>
            </h2>
            {!drafts.length ? (
              <p className="rounded-2xl border border-dashed border-line bg-surface px-4 py-5 text-sm text-muted">No drafts waiting.</p>
            ) : (
              <ul className="space-y-3" data-testid="draft-list">
                {drafts.map((d) => (
                  <li key={d.id}>
                    <Card className="p-4">
                      <div className="mb-2 flex flex-wrap items-center gap-2">
                        <Badge tone="warn">Draft</Badge>
                        <span className="text-xs text-muted">
                          {d.batchName} &middot; {d.subjectName}
                          {d.chapter ? ` · ${d.chapter}` : ""} &middot; {d.difficulty}
                        </span>
                      </div>
                      <p className="whitespace-pre-wrap text-sm font-semibold">{d.body}</p>
                      <ol className="mt-2 space-y-1 text-sm">
                        {d.options.map((o, i) => {
                          const right = (d.answer as { options: number[] }).options.includes(i);
                          return (
                            <li key={i} className={right ? "font-bold text-ok" : "text-muted"}>
                              {String.fromCharCode(65 + i)}. {o} {right && <Check className="inline size-4" aria-label="correct answer" />}
                            </li>
                          );
                        })}
                      </ol>
                      {d.explanation && <p className="mt-2 text-xs text-muted">{d.explanation}</p>}
                      <div className="mt-3 flex gap-2">
                        <ActionForm action={approveDraftAction} success="Draft approved">
                          <input type="hidden" name="id" value={d.id} />
                          <Button type="submit" size="sm">
                            <Check className="size-3.5" aria-hidden /> Approve into the bank
                          </Button>
                        </ActionForm>
                        <ActionForm action={rejectDraftAction} success="Draft rejected">
                          <input type="hidden" name="id" value={d.id} />
                          <Button type="submit" size="sm" variant="secondary">
                            <X className="size-3.5" aria-hidden /> Reject
                          </Button>
                        </ActionForm>
                      </div>
                    </Card>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {done.length > 0 && (
            <section>
              <h2 className="mb-2 text-base font-bold">Already handled</h2>
              <Card className="divide-y divide-line">
                {done.map((d) => (
                  <div key={d.id} className="flex items-center gap-3 px-5 py-3 text-sm">
                    <span className="min-w-0 flex-1 truncate">{d.body}</span>
                    <Badge tone={d.status === "approved" ? "ok" : "neutral"}>{d.status === "approved" ? "In the bank" : "Rejected"}</Badge>
                  </div>
                ))}
              </Card>
            </section>
          )}
        </div>
      )}
    </>
  );
}
