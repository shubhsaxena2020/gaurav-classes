import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { homeFor } from "@/lib/permissions";
import { Anton } from "next/font/google";
import { Rail } from "@/site/rail";
import { Admission } from "@/site/admission-copy";
import { Stage } from "@/site/stage";
import { System } from "@/site/system-copy";
import { Day } from "@/site/day-copy";
import { Round } from "@/site/round-copy";
import { Maths } from "@/site/maths-copy";
import { Exams } from "@/site/exam-picker";
import { centre } from "@/site/centre";
import "./site.css";

const display = Anton({ weight: "400", subsets: ["latin"], variable: "--press" });
export const metadata = {
  title: { absolute: `${centre.name} | Exam coaching in ${centre.city}` },
  description: `Explore exam preparation with ${centre.teacher}, try a timed maths round and request admission at ${centre.name}.`,
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function Home() {
  const user = await getUser();
  if (user) redirect(homeFor(user.role));
  return (
    <main className={`omr ${display.variable}`} id="top">
      <Stage />
      <Rail />
      <header className="mast">
        <a className="imprint" href="#top">
          <svg viewBox="0 0 48 48" width="46" aria-hidden>
            <circle fill="none" stroke="currentColor" strokeWidth="2" cx="24" cy="24" r="22"/>
            <circle fill="none" stroke="currentColor" strokeWidth="3" strokeDasharray="1.5 3" cx="24" cy="24" r="18"/>
            <path fill="currentColor" d="M24 9l4 10h11l-9 7 3 11-9-6-9 6 3-11-9-7h11z"/>
          </svg>
          {centre.name}
        </a>
        <nav aria-label="Explore">
          <a href="#exams">Exams</a><a href="#round">Maths challenge</a>
          <a href="#teacher">{centre.teacher}</a><a href="/results">Results</a>
        </nav>
        <a className="login" href="/login">Sign in <span aria-hidden>↗</span></a>
      </header>
      <section className="opening" id="start">
        <div className="frame">
          <div className="copy">
            <p className="caption"><i/> Competitive exam coaching · {centre.city}</p>
            <h1>Every selection<br/> starts with <em>one<br/> filled <span>circle.
              <svg viewBox="0 0 302 24" aria-hidden="true">
                <path d="M3 18Q126 -1 298 6C210 7 91 11 35 21Q118 10 271 14" />
                <path d="M9 20Q155 0 294 8M31 22Q148 9 245 15" strokeWidth="1" />
              </svg>
            </span></em></h1>
            <div className="actions">
              <a href="/register" className="action">Book a free demo class <span aria-hidden>↗</span></a>
              <a href="/login" className="under">Sign in</a>
            </div>
          </div>
          <div className="art" aria-hidden="true" />
          <a href="#exams" className="scroll cue"><b aria-hidden>↓</b> Scroll to explore</a>
          <div className="folio cue" aria-hidden>01 / 08 <i/></div>
        </div>
      </section>
      <Exams />
      <Maths />
      <Round />
      <Day />
      <System />
      <section id="teacher" className="hold">
        <div className="frame">
          <div className="art" role="img" aria-label={centre.teacher+" in answer bubbles"} style={{backgroundImage:"url("+centre.portrait+")"}} />
          <div className="copy">
            <p className="caption"><i/>07 / 08 · Meet your teacher</p>
            <h2>{centre.teacher}</h2>
            {centre.credentials.map(line=><p className="credential" key={line}>{line}</p>)}
            <p className="rating"><b>★ {centre.google.rating}</b> from {centre.google.reviews} Google reviews</p>
            {centre.google.quotes.map(line=><blockquote key={line}>“{line}” <cite>Google review</cite></blockquote>)}
          </div>
        </div>
      </section>
      <Admission />
    </main>
  );
}
