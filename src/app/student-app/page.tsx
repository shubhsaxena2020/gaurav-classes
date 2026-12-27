import Image from "next/image";
import { ArrowUpRight } from "lucide-react";
import Link from "@/components/ui/link";
import { Site } from "@/components/pages/site";
import intro from "@/components/intro/intro.module.css";
import s from "./app.module.css";

export const metadata = { title: "Student and parent app", description: "See the class timetable, live lessons, practice and tests, and how parents can check attendance and receipts.", robots: { index: true, follow: true } };

const screens = [
  ["live", "Live classes", "Students can follow the whiteboard, raise a hand and vote in a live poll.", "A lesson on successive discounts with a four-option poll"],
  ["timetable", "Timetable", "Check the week’s subjects, teachers and rooms. Changes and cancellations are marked.", "The weekly class schedule for an SSC batch"],
  ["tests", "Tests", "Take a timed test and come back for your marks when the teacher releases them.", "One open test and two published results"],
  ["study", "Study helper", "Ask for extra practice on a topic. Check the working and save the set to your study shelf.", "A draft set of ratio problems with worked answers"],
  ["fees", "Fee receipts", "Parents can check instalments, the balance due and the receipt number for each payment.", "Parent view of the fee balance and two payment receipts"],
  ["marks", "Parent results", "Parents can see their child’s scores and ranks after the teacher publishes the results.", "Parent view of two released test scores and ranks"],
];

export default function StudentAppPage() {
  return (
    <Site course>
      <section className={s.app}>
        <h1>Student app</h1>
        <p>Choose a screen to see what students and parents can do after joining.</p>
        <fieldset>
          <legend className="sr-only">Preview a sample screen</legend>
          {screens.map(([id, name, copy, alt], i) => (
            <div key={id} className={s.option}>
              <label>
                <input className="sr-only" type="radio" name="screen" value={id} defaultChecked={i === 0} aria-describedby={id} />
                {name}
              </label>
              <p id={id}>{copy}</p>
              <figure>
                <Image src={`/screens/${id}.webp`} alt={alt} width={390} height={844} unoptimized loading={i === 0 ? "eager" : "lazy"} />
                <figcaption>Sample</figcaption>
              </figure>
            </div>
          ))}
        </fieldset>
        <Link className={intro.action} href="/login">Sign in <ArrowUpRight /></Link>
      </section>
      <section className={s.family}>
        <h2>For parents</h2>
        <div>
          <p>Ask the centre for a separate parent login linked to your child. You can check attendance, see released test results and follow fee payments from your own phone.</p>
          <Link className={intro.action} href="/contact">Contact the centre <ArrowUpRight /></Link>
        </div>
      </section>
    </Site>
  );
}
