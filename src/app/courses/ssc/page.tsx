import Image from "next/image";
import { ArrowDown, ArrowLeft, ArrowUpRight } from "lucide-react";
import Link from "@/components/ui/link";
import { centre } from "@/components/intro/centre";
import { PhoneLink, Questions, Site } from "@/components/intro/site";
import { AutoRide } from "@/components/intro/auto-ride";
import s from "@/components/intro/intro.module.css";

export const metadata = {
  title: `SSC coaching in ${centre.city}`,
  description: "Explore SSC coaching with Gaurav Sir, review the CGL exam subjects and try a time and distance question.",
};

const notice = "https://ssc.gov.in/api/attachment/uploads/masterData/NoticeBoards/Notice_of_adv_cgl_2026.pdf";

export default function SSCPage() {
  return (
    <Site course>
      <section className={s.ssc}>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- A full navigation returns the shared building to its course tile. */}
        <a href="/#courses" className={s.back}><ArrowLeft /> All courses</a>
        <h1>SSC <span>coaching</span></h1>
        <div className={s.landmark}>
          <svg viewBox="0 0 600 500" aria-hidden>
            <path fill="var(--gold)" d="M122 390a218 218 0 1 1 398 0Z" />
            <path fill="var(--paper)" d="M8 181q0-25 36-27 7-57 62-52 41 1 50 45 46-11 59 34Zm378-46q4-23 32-25 9-38 46-28 9-44 62-40 39 3 48 54 26 1 26 39Z" />
            <path fill="none" stroke="var(--green)" strokeWidth="5" strokeLinecap="round" d="M127 28q16 0 23 15 4-15 22-20m-5 49q11-1 17 9 3-12 15-14m226-31q12 0 17 10 4-11 14-12" />
          </svg>
          <Image src="/brand/ssc.webp" width={620} height={620} alt="" unoptimized loading="eager" fetchPriority="high" />
        </div>
        <div className={s.sscCopy}>
          <p>Prepare for Staff Selection Commission exams in {centre.city} with <Link href="/#gaurav-sir">Gaurav Sir</Link>, who cleared SSC CGL.</p>
          <Link href="/register" className={s.action}>Request admission <ArrowUpRight /></Link>
          <a href="#cgl" className={s.back}>Exam guide <ArrowDown /></a>
        </div>
      </section>
      <section id="cgl" className={s.guide}>
        <div>
          <h2>Inside<br /> SSC CGL</h2>
          <p>The Combined Graduate Level exam is a route to Group B and C posts in central government. It has two computer-based tiers.</p>
          <p>Here’s where to start for Tier I. Check the official notice for dates, eligibility, marking and any changes to the exam.</p>
          <a href={notice} className={s.source}>SSC CGL 2026 notice (PDF) <ArrowUpRight /></a>
        </div>
        <dl>
          <dt>Quantitative aptitude</dt>
          <dd>Fractions, ratios, percentages and averages. Move on to time and distance, algebra, geometry and trigonometry.</dd>
          <dt>General intelligence and reasoning</dt>
          <dd>Recognise patterns in numbers and figures, spot analogies and work through coding and decoding questions.</dd>
          <dt>English comprehension</dt>
          <dd>Read for meaning and practise using words and grammar accurately in context.</dd>
          <dt>General awareness</dt>
          <dd>Review current affairs, history, geography, the economy and science, with a focus on India and its neighbours.</dd>
        </dl>
      </section>
      <section className={s.practice}>
        <div>
          <span className={s.sample}>Sample</span>
          <h2>Time &amp;<br /> distance</h2>
          <p>Six kilometres to class. Fifteen minutes to get there. Can you find the right speed without a calculator?</p>
        </div>
        <AutoRide />
      </section>
      <Questions items={[
        ["Can I apply for SSC CGL?", <>Most posts require a bachelor’s degree or equivalent. Some have specific subject or language requirements. Check the age limits and qualifications for your post in the <a href="https://ssc.gov.in/">current SSC notice</a>.</>],
        ["How do I choose an SSC batch?", <>Call <PhoneLink /> with your target exam and the topics you want to work on. Ask about subject coverage, class times and fees before you apply.</>],
        ["Does admission register me for the exam?", <>No. Your <Link href="/register">admission request</Link> goes to Gaurav Classes. Apply separately for the examination on the <a href="https://ssc.gov.in/">official SSC website</a>.</>],
      ]} />
    </Site>
  );
}
