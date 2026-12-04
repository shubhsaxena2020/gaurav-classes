import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { ArrowLeft } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { workableBatches } from "@/server/access";
import { listQuestions } from "@/server/tests";
import { TestBuilder } from "@/components/test-forms";
import { EmptyState, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "New test" };
export const dynamic = "force-dynamic";

/** "2026-12-05T18:30" in India time, for the datetime-local defaults. */
function istInput(d: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

export default async function NewTestPage() {
  const user = await requirePath("/tests");
  const scope = scopeOf(user);
  const db = await getDb();
  const [batches, questions] = await Promise.all([workableBatches(db, scope), listQuestions(db, scope, { limit: 1000 })]);
  const now = new Date().getTime();
  return (
    <>
      <Link href="/tests" className="mb-3 inline-flex items-center gap-1 text-sm font-semibold text-muted hover:text-brand">
        <ArrowLeft className="size-4" aria-hidden /> Tests
      </Link>
      <PageHeader title="New test" subtitle="The test starts as a draft. Students see it only after you publish it." />
      {!batches.length ? (
        <EmptyState title="No batches to build a test for" body="You can build tests for batches you teach." />
      ) : (
        <TestBuilder
          batches={batches.map((b) => ({ id: b.id, branchId: b.branchId, label: `${b.name} (${b.branchName})` }))}
          questions={questions.map((q) => ({ id: q.id, branchId: q.branchId, subject: q.subjectName, chapter: q.chapter, difficulty: q.difficulty, type: q.type, body: q.body }))}
          defaults={{ startsAt: istInput(new Date(now + 3600_000)), endsAt: istInput(new Date(now + 7 * 24 * 3600_000)) }}
        />
      )}
    </>
  );
}
