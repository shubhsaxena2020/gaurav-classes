import type { Metadata } from "next";
import { ArrowUpRight, Trophy } from "lucide-react";
import { getDb, isDemoMode } from "@/db";
import { centre } from "@/components/intro/centre";
import { Site } from "@/components/pages/site";
import Link from "@/components/ui/link";
import intro from "@/components/intro/intro.module.css";
import s from "./results.module.css";
import { publicWins } from "@/server/wins";

export const metadata: Metadata = {
  title: "Our results",
  description: "Read the Google rating for Gaurav Classes, see selections shared with permission and find your own test marks.",
  robots: { index: true, follow: true },
};
export const dynamic = "force-dynamic";

/**
 * The public results page: no sign-in, no client script of its own (plain server HTML; the next page is an ordinary link). It lists only wins an admin
 * marked "show on the public page", which needs the family's consent to show the name, and from each it prints the first name, the exam, the result and the
 * year, plus the photo when one was added. Never a surname, class, phone or id.
 */
export default async function ResultsPage({ searchParams }: { searchParams: Promise<{ cursor?: string }> }) {
  const sp = await searchParams;
  const page = await publicWins(await getDb(), sp.cursor);
  const sample = isDemoMode() || process.env.DEMO_PILOT === "1";
  return (
    <Site>
      <div className={s.banner}>
        <h1>Our results</h1>
        <p>We will list selections here only with the student&apos;s permission.</p>
        <p><Link href="/#reviews" className="underline underline-offset-4">{centre.rating} on Google from {centre.reviews} reviews</Link></p>
        <svg className={s.rosette} viewBox="0 0 340 360" aria-hidden>
          <path fill="var(--sky)" d="m125 180 79 25-82 147-17-51-55 14Z" />
          <path fill="var(--green)" d="m157 200 77-19 61 136-53-14-19 49Z" />
          <path fill="none" stroke="var(--paper)" strokeWidth="5" d="m87 291 44-84m128 85-43-92" />
          <g transform="translate(171 144)">
            {Array.from({ length: 24 }, (_, i) => (
              <g key={i} transform={`rotate(${i * 15})`}>
                <path d="M0 0-18-121 0-135 18-121Z" fill="var(--gold)" />
                <path d="M0 0V-135l18 14Z" fill="#ed930f" />
              </g>
            ))}
            <circle r="102" fill="#da730c" cy="6" />
            <circle r="101" fill="var(--paper)" />
            <circle r="89" fill="var(--gold)" stroke="var(--green)" strokeWidth="4" />
            <path fill="var(--red)" d="M0-70 19-23 70-20 30 12 43 62 0 33-43 62-30 12-70-20-19-23Z" />
          </g>
          <path fill="var(--paper)" d="m45 26-8 38-26-28Zm250 190 40-17-13 33ZM16 220l41-19-26 36Z" />
        </svg>
      </div>
      <div className={s.board}>
        {!page.rows.length ? (
          <p className={s.empty} data-testid="results-empty">No public results to show yet.</p>
        ) : (
          <ul data-testid="results-list">
            {page.rows.map(w => (
              <li key={w.id} data-testid="public-win">
                {w.hasPhoto ? (
                  // eslint-disable-next-line @next/next/no-img-element -- Our own photo route, already sized.
                  <img src={`/api/wins/${w.id}/photo`} alt={`${w.firstName}, ${w.exam}`} width={80} height={80} loading="lazy" decoding="async" />
                ) : <Trophy aria-hidden />}
                <div>
                  <h2>{w.firstName}</h2>
                  <p>{w.exam} · {w.year}</p>
                </div>
                <p>{sample && <span className={intro.sample}>Sample</span>} {w.result}</p>
              </li>
            ))}
          </ul>
        )}
        {page.next && <a href={`/results?cursor=${encodeURIComponent(page.next)}`} className={intro.action}>More results <ArrowUpRight /></a>}
        <div className={s.private}>
          <h2>Looking for your marks?</h2>
          <p>Sign in to see your marks in the <Link className="font-bold underline underline-offset-4" href="/student-app">student app</Link> once your teacher releases them.</p>
          <Link className={intro.action} href="/login">Sign in <ArrowUpRight /></Link>
        </div>
      </div>
    </Site>
  );
}
