import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { AuthzError, UserError } from "@/lib/errors";
import { workableBatches } from "@/server/access";
import { getTestForStaff, listQuestions } from "@/server/tests";
import { fmtMarks } from "@/server/tests-core";
import { TestBuilder } from "@/components/test-forms";
import { EmptyState, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Edit test" };
export const dynamic = "force-dynamic";

function istInput(d: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

export default async function EditTestPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePath("/tests");
  const { id } = await params;
  const scope = scopeOf(user);
  const db = await getDb();
  let d: Awaited<ReturnType<typeof getTestForStaff>>;
  try {
    d = await getTestForStaff(db, scope, id);
  } catch (e) {
    if (e instanceof AuthzError || e instanceof UserError) notFound();
    throw e;
  }
  const { test, questions: tqs, attempts } = d;
  const [batches, bank] = await Promise.all([workableBatches(db, scope), listQuestions(db, scope, { limit: 1000 })]);
  const now = new Date().getTime();
  const first = tqs[0];
  return (
    <>
      <Link href={`/tests/${test.id}`} className="mb-3 inline-flex items-center gap-1 text-sm font-semibold text-muted hover:text-brand">
        <ArrowLeft className="size-4" aria-hidden /> {test.title}
      </Link>
      <PageHeader title="Edit test" subtitle="Only a draft with no attempts can be edited. Picking questions again copies their current text into the test." />
      {test.status !== "draft" || attempts > 0 ? (
        <EmptyState title="This test can no longer be edited" body="It is published or students have already started it. Hide it from students first (only possible before anyone starts), or build a new test." />
      ) : (
        <TestBuilder
          batches={batches.map((b) => ({ id: b.id, branchId: b.branchId, label: `${b.name} (${b.branchName})` }))}
          questions={bank.map((q) => ({ id: q.id, branchId: q.branchId, subject: q.subjectName, chapter: q.chapter, difficulty: q.difficulty, type: q.type, body: q.body }))}
          defaults={{ startsAt: istInput(new Date(now + 3600_000)), endsAt: istInput(new Date(now + 7 * 24 * 3600_000)) }}
          test={{
            id: test.id,
            batchId: test.batchId,
            title: test.title,
            startsAt: istInput(test.startsAt),
            endsAt: istInput(test.endsAt),
            durationMin: test.durationMin,
            marks: fmtMarks(first?.marks ?? 400),
            negative: fmtMarks(first?.negative ?? 100),
            pickedIds: tqs.map((q) => q.questionId).filter((x): x is string => !!x),
          }}
        />
      )}
    </>
  );
}
