import Image from "next/image";
import { ArrowUpRight, Plus } from "lucide-react";
import { centre } from "@/components/intro/centre";
import { Site } from "@/components/pages/site";
import Link from "@/components/ui/link";
import intro from "@/components/intro/intro.module.css";
import s from "./teacher.module.css";

export const metadata = { title: `Gaurav Sir | Maths teacher in ${centre.city}`, description: "Meet Gaurav Sir, selected in SSC CGL and UPSI, and try a percentage problem two ways.", robots: { index: true, follow: true } };

export default function TeacherPage() {
  return (
    <Site>
      <section className={s.teacher}>
        <h1>Gaurav Sir</h1>
        <div className={s.about}>
          <figure>
            <Image src="/brand/gaurav-sir.webp" alt="Gaurav Sir" width={178} height={205} unoptimized loading="eager" />
            <figcaption>Gaurav Classes, {centre.city}</figcaption>
          </figure>
          <div>
            <h2>“magician of Maths”</h2>
            <p>Google review</p>
            <p>Gaurav Sir teaches maths in {centre.city}. He has 15 years of experience and was selected in SSC CGL and UPSI.</p>
            <Link className={intro.action} href="/#courses">Explore courses <ArrowUpRight /></Link>
          </div>
        </div>
      </section>
      <section className={s.lesson}>
        <div>
          <h2>Before the shortcut</h2>
          <blockquote>“Although he knows every shortcut and trick for any sum … he asks every student to go thru the basic of each chapter”</blockquote>
          <p>Google review · {centre.rating} stars from {centre.reviews} reviews</p>
        </div>
        <div className={s.board}>
          <span className={intro.sample}>Sample</span>
          <p>What’s 12.5% of 640?</p>
          <details>
            <summary>Work it out <Plus aria-hidden /></summary>
            <p>10% of 640 = 64<br />2.5% is a quarter of 10%, so add 16.<br />64 + 16 = 80</p>
          </details>
          <details>
            <summary>See the shortcut <Plus aria-hidden /></summary>
            <p>12.5% = 1/8<br />640 ÷ 8 = 80</p>
          </details>
        </div>
      </section>
    </Site>
  );
}
