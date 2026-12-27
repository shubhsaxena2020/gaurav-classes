import Image from "next/image";
import { ArrowDown, ArrowLeft, ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import Link from "@/components/ui/link";
import { ExamFacts, Preparation } from "./exam-facts";
import type { Exam } from "./exam-guides";
import { Enquiry } from "./enquiry";
import { Practice } from "./practice";
import { centre } from "./centre";
import { PhoneLink, Questions, Site } from "./site";
import s from "./intro.module.css";
import c from "./course.module.css";

type CourseProps = {
  name: Exam;
  intro: string;
  artwork: ReactNode;
  lesson: ReactNode;
  children: ReactNode;
  notice: [string, string];
  faq: [string, ReactNode];
};

export function Course({ name, intro, artwork, lesson, children, notice, faq }: CourseProps) {
  const id = name.toLowerCase();
  return (
    <div className={c.course} data-course={id}>
      <Site course>
        <section className={c.hero}>
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- Share the object across document navigations. */}
          <a href="/#courses" className={s.back}><ArrowLeft /> All courses</a>
          <h1>{name} <span>coaching</span></h1>
          <div className={c.object} aria-hidden>
            <svg viewBox="0 0 600 540" fill="none">{artwork}</svg>
            <Image src={`/brand/${id}.webp`} alt="" width={560} height={560} loading="eager" fetchPriority="high"
              style={{ "--object": `gc-${id}` } as React.CSSProperties} unoptimized />
          </div>
          <div className={c.copy}>
            <p>{intro}</p>
            <a href="#enquiry" className={s.action}>Enquire about a batch <ArrowUpRight /></a>
            <a href="#try" className={s.back}>Try a question <ArrowDown /></a>
          </div>
        </section>
        <section className={c.guide}>
          <ExamFacts exam={name} notice={notice} />
          <div><h2>What to study</h2>{children}</div>
        </section>
        <Preparation exam={name} />
        <section id="try" className={c.lab}>
          {lesson}
        </section>
        <Practice exam={name} />
        <Enquiry exam={name} />
        <Questions items={[
          faq,
          [`How do I join ${/^(SSC|NDA|Airforce)$/i.test(name) ? "an" : "a"} ${name} batch?`, <>Call <PhoneLink /> to check subjects, timings and fees with Gaurav Classes in {centre.city}. You can also <Link href="/register">request admission</Link> online.</>],
          ["Does joining register me for the exam?", <>No. Admission is for coaching only. Apply separately through the recruiting organisation named in the <a href="#exam-notice">exam notice</a>.</>],
        ]} />
      </Site>
    </div>
  );
}

export function Problem({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <span className={s.sample}>Sample</span>
      <h2>{title}</h2>
      <p>{children}</p>
    </div>
  );
}
