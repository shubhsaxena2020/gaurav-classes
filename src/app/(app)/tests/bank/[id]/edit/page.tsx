import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { listBankSubjects, listQuestions } from "@/server/tests";
import { AddQuestionForm } from "@/components/test-forms";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Edit question" };
export const dynamic = "force-dynamic";

export default async function EditQuestionPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePath("/tests");
  const { id } = await params;
  const scope = scopeOf(user);
  const db = await getDb();
  const [subjects, all] = await Promise.all([listBankSubjects(db), listQuestions(db, scope, { limit: 1000 })]);
  const q = all.find((x) => x.id === id);
  if (!q) notFound();
  const letters = q.type === "numeric" ? "" : (q.answer as { options: number[] }).options.map((i) => String.fromCharCode(65 + i)).join(",");
  return (
    <>
      <Link href="/tests/bank" className="mb-3 inline-flex items-center gap-1 text-sm font-semibold text-muted hover:text-brand">
        <ArrowLeft className="size-4" aria-hidden /> Question bank
      </Link>
      <PageHeader title="Edit question" subtitle="Tests that already use this question keep their own copy, so past and scheduled tests do not change." />
      <div className="max-w-3xl">
        <AddQuestionForm
          branches={[]}
          subjects={subjects.map((s) => ({ id: s.id, label: `${s.name} (${s.programmeName})` }))}
          question={{
            id: q.id,
            subjectId: q.subjectId,
            chapter: q.chapter,
            difficulty: q.difficulty,
            type: q.type,
            body: q.body,
            options: q.options,
            answer: q.type === "numeric" ? String((q.answer as { value: number }).value) : letters,
            tolerance: q.type === "numeric" ? String((q.answer as { tolerance: number }).tolerance || "") : "",
            explanation: q.explanation,
          }}
        />
      </div>
    </>
  );
}
