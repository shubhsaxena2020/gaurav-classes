import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { ArrowLeft, Pencil, Trash2 } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { removeQuestionAction } from "@/actions/tests";
import { listBranches } from "@/server/branches";
import { listBankSubjects, listQuestions } from "@/server/tests";
import { TYPE_LABEL } from "@/server/tests-core";
import { AddQuestionForm, ImportQuestionsForm } from "@/components/test-forms";
import { ActionForm, Badge, Button, Card, EmptyState, PageHeader, Select } from "@/components/ui";

export const metadata: Metadata = { title: "Question bank" };
export const dynamic = "force-dynamic";

export default async function BankPage({ searchParams }: { searchParams: Promise<{ subject?: string; chapter?: string; difficulty?: string; q?: string }> }) {
  const user = await requirePath("/tests");
  const sp = await searchParams;
  const scope = scopeOf(user);
  const db = await getDb();
  const [branches, subjects, all] = await Promise.all([listBranches(db, scope), listBankSubjects(db), listQuestions(db, scope, { limit: 1000 })]);
  const rows = await listQuestions(db, scope, { subjectId: sp.subject, chapter: sp.chapter, difficulty: sp.difficulty, q: sp.q, limit: 200 });
  const chapters = [...new Set(all.filter((q) => !sp.subject || q.subjectId === sp.subject).map((q) => q.chapter).filter(Boolean))].sort();
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  const branchOpts = branches.filter((b) => b.active).map((b) => ({ id: b.id, label: b.name }));
  const subjectOpts = subjects.map((s) => ({ id: s.id, label: `${s.name} (${s.programmeName})` }));
  return (
    <>
      <Link href="/tests" className="mb-3 inline-flex items-center gap-1 text-sm font-semibold text-muted hover:text-brand">
        <ArrowLeft className="size-4" aria-hidden /> Tests
      </Link>
      <PageHeader title="Question bank" subtitle="Questions are kept per branch, filed under a subject and a chapter. Tests copy the questions they use, so later edits never change a past result." />

      <form className="mb-4 flex flex-wrap items-end gap-2" method="get">
        <Select name="subject" defaultValue={sp.subject ?? ""} aria-label="Subject" className="max-w-56">
          <option value="">All subjects</option>
          {subjects.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} ({s.programmeName})
            </option>
          ))}
        </Select>
        <Select name="chapter" defaultValue={sp.chapter ?? ""} aria-label="Chapter" className="max-w-48">
          <option value="">All chapters</option>
          {chapters.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
        <Select name="difficulty" defaultValue={sp.difficulty ?? ""} aria-label="Difficulty" className="max-w-36">
          <option value="">Any difficulty</option>
          <option value="easy">Easy</option>
          <option value="medium">Medium</option>
          <option value="hard">Hard</option>
        </Select>
        <input name="q" defaultValue={sp.q ?? ""} placeholder="Search text" aria-label="Search" className="h-10 w-48 rounded-lg border border-line bg-surface px-3 text-sm" />
        <Button type="submit" variant="secondary">
          Filter
        </Button>
      </form>

      {!rows.length ? (
        <EmptyState title="No questions match" body="Add a question below or import a CSV file." />
      ) : (
        <Card className="divide-y divide-line overflow-hidden" data-testid="bank-list">
          {rows.map((q) => (
            <div key={q.id} className="flex flex-wrap items-start gap-3 px-5 py-4" data-testid="bank-question">
              <div className="min-w-0 flex-1 basis-72">
                <p className="whitespace-pre-wrap break-words text-sm font-semibold">{q.body}</p>
                {q.type !== "numeric" && (
                  <ol className="mt-1.5 space-y-0.5 text-sm text-muted">
                    {q.options.map((o, i) => {
                      const right = (q.answer as { options: number[] }).options.includes(i);
                      return (
                        <li key={i} className={right ? "font-semibold text-ok" : undefined}>
                          {String.fromCharCode(65 + i)}. {o}
                          {right && " (right)"}
                        </li>
                      );
                    })}
                  </ol>
                )}
                {q.type === "numeric" && (
                  <p className="mt-1.5 text-sm font-semibold text-ok">
                    Answer: {(q.answer as { value: number }).value}
                    {(q.answer as { tolerance: number }).tolerance ? ` (plus or minus ${(q.answer as { tolerance: number }).tolerance})` : ""}
                  </p>
                )}
                <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                  <Badge tone="brand">{q.subjectName}</Badge>
                  {q.chapter && <Badge>{q.chapter}</Badge>}
                  <Badge tone={q.difficulty === "hard" ? "bad" : q.difficulty === "easy" ? "ok" : "warn"}>{q.difficulty}</Badge>
                  <span>{TYPE_LABEL[q.type]}</span>
                  {branches.length > 1 && <span>&middot; {branchName.get(q.branchId)}</span>}
                </p>
              </div>
              <Link href={`/tests/bank/${q.id}/edit`} prefetch={false} aria-label="Edit question" className="inline-flex h-8 items-center rounded-lg px-3 text-muted hover:bg-brand-tint hover:text-brand">
                <Pencil className="size-4" aria-hidden />
              </Link>
              <ActionForm action={removeQuestionAction} success="Question removed" confirm={{ title: "Remove this question from the bank?" }}>
                <input type="hidden" name="id" value={q.id} />
                <Button type="submit" size="sm" variant="ghost" aria-label="Remove question">
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </ActionForm>
            </div>
          ))}
        </Card>
      )}

      <div className="mt-8 grid gap-4 lg:grid-cols-2">
        <AddQuestionForm branches={branchOpts} subjects={subjectOpts} />
        <ImportQuestionsForm branches={branchOpts} subjects={subjectOpts} />
      </div>
    </>
  );
}
