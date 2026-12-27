import { ArrowUpRight } from "lucide-react";
import { guides, type Exam } from "./exam-guides";
import s from "./intro.module.css";
import c from "./course.module.css";

export function ExamFacts({ exam, notice }: { exam: Exam; notice: [string, string] }) {
  const guide = guides[exam];
  return (
    <div className={c.facts}>
      <h2>{guide.target}</h2>
      <h3>Eligibility</h3>
      <p>{guide.eligibility}</p>
      <h3>Stages and pattern</h3>
      <p>{guide.pattern}</p>
      <a id="exam-notice" href={notice[1]} className={s.source}>{notice[0]} <ArrowUpRight /></a>
      <p><a href={guide.authority}>Check the official notice for this year&apos;s dates and age limits</a>.</p>
    </div>
  );
}

export function Preparation({ exam }: { exam: Exam }) {
  return (
    <section className={c.prep}>
      <h2>How we prepare you</h2>
      <p>{guides[exam].practice} Ask the centre which subjects your batch covers.</p>
    </section>
  );
}
