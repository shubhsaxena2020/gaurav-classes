import type { Metadata } from "next";
import { Trophy } from "lucide-react";
import { getDb } from "@/db";
import { Brand } from "@/components/brand";
import { publicWins } from "@/server/wins";

export const metadata: Metadata = {
  title: "Our results",
  description: "Achievements of Gaurav Classes students in competitive exams.",
  robots: process.env.DEMO_PILOT === "1" || process.env.DEMO_DATASET === "exam" ? { index: false, follow: false } : { index: true, follow: true },
};
export const dynamic = "force-dynamic";

/**
 * The public results page: no sign-in, no client script of its own (plain server HTML; the next page is an ordinary link). It lists only wins an admin
 * marked "show on the public page", which needs the family's consent to show the name, and from each it prints the first name, the exam, the result and the
 * branch, plus the photo when one was added. Never a surname, class, phone or id.
 */
export default async function ResultsPage({ searchParams }: { searchParams: Promise<{ cursor?: string }> }) {
  const sp = await searchParams;
  const page = await publicWins(await getDb(), sp.cursor);
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <Brand tagline="Coaching centre" />
          <a href="/login" className="press inline-flex min-h-10 items-center rounded-lg border border-line bg-surface px-4 text-sm font-bold text-brand hover:bg-surface-2">Sign in</a>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
        <h1 className="text-3xl font-bold tracking-tight">Our results</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted">Achievements of our students, shared with their families&apos; consent.</p>
        {!page.rows.length ? (
          <p className="mt-10 rounded-2xl border border-line bg-surface p-8 text-center text-sm text-muted" data-testid="results-empty">Results will appear here soon.</p>
        ) : (
          <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="results-list">
            {page.rows.map((w) => (
              <li key={w.id} className="flex gap-3 rounded-2xl border border-line bg-surface p-4 shadow-card" data-testid="public-win">
                {w.hasPhoto ? (
                  // eslint-disable-next-line @next/next/no-img-element -- our own route, fixed size, no layout shift
                  <img src={`/api/wins/${w.id}/photo`} alt={`${w.firstName}, ${w.exam}`} width={64} height={64} loading="lazy" decoding="async" className="size-16 shrink-0 rounded-xl object-cover" />
                ) : (
                  <span className="grid size-16 shrink-0 place-items-center rounded-xl bg-warn-tint text-warn" aria-hidden><Trophy className="size-7" /></span>
                )}
                <div className="min-w-0">
                  <h2 className="break-words text-lg font-extrabold">{w.firstName}</h2>
                  <p className="break-words text-sm font-semibold text-brand">{w.result}</p>
                  <p className="break-words text-xs text-muted">{w.exam} &middot; {w.year}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
        {page.next && (
          <p className="mt-8 text-center">
            <a href={`/results?cursor=${encodeURIComponent(page.next)}`} className="press inline-flex min-h-10 items-center rounded-lg border border-line bg-surface px-4 text-sm font-bold text-brand hover:bg-surface-2">More results</a>
          </p>
        )}
      </main>
      <footer className="border-t border-line py-6 text-center text-xs text-muted">&copy; Gaurav Classes</footer>
    </div>
  );
}
