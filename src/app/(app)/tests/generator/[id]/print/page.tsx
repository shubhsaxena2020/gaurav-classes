import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { AuthzError, UserError } from "@/lib/errors";
import { isUuid } from "@/server/access";
import { getReviewTest } from "@/server/ai/testgen/review";
import { fmtMarks } from "@/server/tests-core";

export const metadata: Metadata = { title: "Print test" };
export const dynamic = "force-dynamic";

/** The paper for the exam hall, or (with ?key=1) the separate answer key. Print it from the browser. */
export default async function PrintPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ key?: string }> }) {
  const { id } = await params;
  const key = (await searchParams).key === "1";
  const user = await requirePath("/tests");
  if (!isUuid(id)) notFound();
  let data;
  try {
    data = await getReviewTest(await getDb(), scopeOf(user), id);
  } catch (e) {
    if (e instanceof UserError || e instanceof AuthzError) notFound();
    throw e;
  }
  const { test, rows } = data;
  const letter = (i: number) => "ABCDEF"[i] ?? "?";
  const total = rows.reduce((a, q) => a + q.marks, 0);
  return (
    <article className="mx-auto max-w-3xl bg-white p-6 text-black print:p-0" data-testid={key ? "answer-key" : "paper"}>
      <style>{`@media print { aside, header, nav, [data-no-print] { display: none !important; } body { background: #fff; } }`}</style>
      <button type="button" data-no-print className="mb-4 rounded border px-3 py-1 text-sm">
        Use your browser&apos;s Print (Ctrl+P)
      </button>
      <h1 className="text-xl font-bold">{test.title}</h1>
      <p className="mb-4 text-sm">
        {key ? "Answer key" : `Time: ${test.durationMin} minutes. Total marks: ${fmtMarks(total)}.${rows[0]?.negative ? ` Wrong answer: -${fmtMarks(rows[0].negative)}.` : ""}`}
      </p>
      {key ? (
        <ol className="space-y-2 text-sm">
          {rows.map((q, i) => (
            <li key={q.id}>
              <span className="font-bold">{i + 1}.</span> {q.type === "numeric" ? String((q.answer as { value: number }).value) : (q.answer as { options: number[] }).options.map(letter).join(", ")}
              {q.explanation && <span className="text-gray-700"> &mdash; {q.explanation}</span>}
            </li>
          ))}
        </ol>
      ) : (
        <ol className="space-y-4 text-sm">
          {rows.map((q, i) => (
            <li key={q.id} className="break-inside-avoid">
              <p>
                <span className="font-bold">{i + 1}.</span> {q.body}
              </p>
              {q.options.length > 0 && (
                <ul className="ml-5 mt-1 grid grid-cols-1 gap-0.5 sm:grid-cols-2">
                  {q.options.map((o, j) => (
                    <li key={j}>
                      ({letter(j)}) {o}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      )}
    </article>
  );
}
