import Image from "next/image";
import { ArrowUpRight } from "lucide-react";
import { exams } from "./centre";
import s from "./intro.module.css";

export function Courses() {
  return (
    <section id="courses" className={s.courses}>
      <h2>Choose your exam</h2>
      <div className={s.grid}>
        {exams.map(name => {
          const id = name.toLowerCase();
          // The browser carries each miniature into its course page on document navigation.
          return (
            <a key={id} href={`/courses/${id}`} aria-label={`${name} course`}>
              <span>{name}</span>
              <Image src={`/brand/${id}.webp`} alt="" width={420} height={420} unoptimized
                style={{ "--object": `gc-${id}` } as React.CSSProperties} />
              <ArrowUpRight aria-hidden />
            </a>
          );
        })}
      </div>
    </section>
  );
}
