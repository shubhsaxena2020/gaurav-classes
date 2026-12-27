import { ArrowUpRight } from "lucide-react";
import Link from "@/components/ui/link";
import { Site } from "@/components/intro/site";
import { exams } from "@/components/intro/centre";
import { guides } from "@/components/intro/exam-guides";
import c from "@/components/intro/coaching.module.css";

export const metadata = {
  title: "Compare eight competitive exams",
  description: "Compare qualifications, subjects and selection stages for eight exam groups. Open a course for the official notice and practice questions.",
  robots: { index: true, follow: true },
};

export default function Exams() {
  return (
    <Site>
      <div className={c.banner}>
        <h1>Compare exams</h1>
        <p>Each row shows one recruitment example. Choose an exam to check its official notice and the requirements for your post.</p>
      </div>
      <div className={c.compare}>
        {exams.map(name => {
          const guide = guides[name];
          return (
            <Link key={name} href={`/courses/${name.toLowerCase()}`}>
              <h2>{name}</h2>
              <div><strong>{guide.target}</strong><p>{guide.qualification}</p></div>
              <div><strong>{guide.format}</strong><p>{guide.subjects}</p></div>
              <ArrowUpRight />
            </Link>
          );
        })}
      </div>
    </Site>
  );
}
