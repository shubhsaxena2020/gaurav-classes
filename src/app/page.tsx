import Image from "next/image";
import { redirect } from "next/navigation";
import { ArrowDown, ArrowUpRight, Star } from "lucide-react";
import Link from "@/components/ui/link";
import { centre } from "@/components/intro/centre";
import { Courses } from "@/components/intro/courses";
import { Journey } from "@/components/intro/journey";
import { Admissions } from "@/components/intro/admissions";
import { StudentDay } from "@/components/intro/student-day";
import { AutoRide } from "@/components/intro/auto-ride";
import { Site, Questions, PhoneLink } from "@/components/intro/site";
import s from "@/components/intro/intro.module.css";
import { getUser } from "@/lib/auth";
import { homeFor } from "@/lib/permissions";

export const metadata = {
  title: { absolute: `Gaurav Classes, ${centre.city} | Government exam coaching` },
  description: "Explore eight exam courses, try a maths problem and find out how to join Gaurav Sir’s classes.",
};

export const dynamic = "force-dynamic";

export default async function Home() {
  const user = await getUser();
  if (user) redirect(homeFor(user.role));
  return (
    <Site>
      <section className={s.hero}>
        <h1>Gaurav Classes</h1>
        <AutoRide />
        <div className={s.intro}>
          <p>Government exam coaching<br /> in {centre.city} with Gaurav Sir.</p>
          <a href="#courses" className={s.action}>Explore courses <ArrowDown /></a>
        </div>
        <a className={s.rating} href="#gaurav-sir">
          <span aria-hidden>{[1, 2, 3, 4, 5].map(n => <Star key={n} fill="currentColor" />)}</span>
          <strong>{centre.rating} on Google</strong>
          {centre.reviews} reviews
        </a>
      </section>
      <Courses />
      <Journey />
      <section className={s.teacher} id="gaurav-sir">
        <figure>
          <Image src="/brand/gaurav-sir.webp" alt="Gaurav Sir" width={178} height={205} unoptimized loading="eager" />
          <figcaption>Gaurav Sir</figcaption>
        </figure>
        <div>
          <h2>“Magician<br /> of Maths”</h2>
          <p className={s.credit}>Google review</p>
          <p>Gaurav Sir has 15 years of experience and was selected in SSC CGL and UPSI. His students remember what comes before the shortcuts.</p>
          <blockquote>“Although he knows every shortcut and trick for any sum ... he asks every student to go thru the basic of each chapter”</blockquote>
          <p className={s.credit}>Google review · {centre.rating} stars from {centre.reviews} reviews as of {centre.reviewedOn}</p>
          <Link href="/gaurav-sir" className={s.action}>Meet Gaurav Sir <ArrowUpRight /></Link>
        </div>
      </section>
      <StudentDay />
      <Questions help={<Admissions />} items={[
        ["How do I join a batch?", <>Send an <Link href="/register">admission request</Link>. You can leave the batch open if you’re unsure. The centre confirms your admission and fees.</>],
        ["What are the fees and timings?", <>Call <PhoneLink /> with the exam you’re preparing for. Ask about the next batch, class times and the current fee.</>],
        ["Where are classes held?", <>Gaurav Classes is in {centre.city}. For directions before you visit, call <PhoneLink index={1} />.</>],
        ["Where can I find study materials?", <>Browse the <Link href="/store">study store</Link>. If you’re already enrolled, <Link href="/login">sign in</Link> for your batch’s notes.</>],
      ]} />
    </Site>
  );
}
