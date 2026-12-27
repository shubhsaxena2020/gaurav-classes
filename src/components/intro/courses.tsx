import Image from "next/image";
import { ArrowUpRight } from "lucide-react";
import { exams } from "./centre";
import { guides } from "./exam-guides";
import s from "./intro.module.css";

export function Courses() {
  return (
    <section id="courses" className={s.courses}>
      <h2>Courses by exam</h2>
      <div className={s.grid}>
        {exams.map(name => {
          const id = name.toLowerCase();
          const guide = guides[name];
          // The browser carries each miniature into its course page on document navigation.
          return (
            <a key={id} href={`/courses/${id}`} aria-label={`${name} course`}>
              <span>{name}</span>
              <picture>
                <source media="(max-width: 480px)" srcSet={`/brand/thumbs/${id}.webp`} />
                <Image src={`/brand/${id}.webp`} alt="" width={420} height={420} unoptimized fetchPriority="low"
                  style={{ "--object": `gc-${id}` } as React.CSSProperties} />
              </picture>
              <div>
                <strong>{guide.target}</strong>
                <p>{guide.qualification}</p>
                <p>{guide.subjects}</p>
                <p>{guide.format}</p>
              </div>
              <b>Course details <ArrowUpRight aria-hidden /></b>
            </a>
          );
        })}
      </div>
    </section>
  );
}
