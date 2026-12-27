import Image from "next/image";
import { redirect } from "next/navigation";
import { ArrowUpRight, Phone, Star } from "lucide-react";
import Link from "@/components/ui/link";
import { centre } from "@/components/intro/centre";
import { Courses } from "@/components/intro/courses";
import { Journey } from "@/components/intro/journey";
import { ParentQuestions } from "@/components/intro/parent-questions";
import c from "@/components/intro/coaching.module.css";
import { StudentDay } from "@/components/intro/student-day";
import { AutoRide } from "@/components/intro/auto-ride";
import { Site } from "@/components/intro/site";
import s from "@/components/intro/intro.module.css";
import { getUser } from "@/lib/auth";
import { homeFor } from "@/lib/permissions";

export const metadata = {
  title: { absolute: `Gaurav Classes, ${centre.city} | Government exam coaching` },
  description: "Gaurav Sir teaches SSC, Bank, Police, Railway, UPSSSC, Airforce, TGT and NDA aspirants in Kanpur. Compare courses, try free maths sheets and book a class.",
  robots: { index: true, follow: true },
};

const organisation = {
  "@context": "https://schema.org",
  "@type": "EducationalOrganization",
  name: "GAURAV CLASSES",
  telephone: centre.phones.map(number => `+91${number}`),
  address: { "@type": "PostalAddress", addressLocality: centre.city, addressCountry: "IN" },
};

export const dynamic = "force-dynamic";

export default async function Home() {
  const user = await getUser();
  // In the demo the website stays visible while someone is signed in, so both can be shown side by side.
  if (user && process.env.DEMO_PILOT !== "1") redirect(homeFor(user.role));
  return (
    <Site>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(organisation).replace(/</g, "\\u003c") }} />
      <section className={s.hero}>
        <h1>Gaurav Classes</h1>
        <AutoRide />
        <div className={s.intro}>
          <p>Coaching for SSC, Bank, Police, Railway, UPSSSC, Airforce, TGT and NDA in Kanpur, taught by Gaurav Sir.</p>
          <Link href="/contact#enquiry" className={s.action}>Book a free demo class</Link>
          <a className={s.call} href={`tel:+91${centre.phones[0]}`}><Phone /> Call</a>
        </div>
        <a className={s.rating} href="#reviews">
          <span aria-hidden>{[1, 2, 3, 4, 5].map(n => <Star key={n} fill="currentColor" />)}</span>
          <strong>{centre.rating} on Google</strong>
          {centre.reviews} reviews
        </a>
      </section>
      <Journey />
      <Courses />
      <section className={c.steps} id="week">
        <h2>How a week here works</h2>
        <ol>
          <li><strong>Class with Gaurav Sir</strong>Work through a topic such as percentages. Write out each step before trying a shortcut.</li>
          <li><strong>Practice at home</strong>Try the same method on different numbers. Mark questions that took too long.</li>
          <li><strong>Timed test</strong>Check your working against the solutions. Note where you lost marks.</li>
          <li><strong>Doubts and live class</strong>Bring a difficult question to class. When your batch goes live, join from the app.</li>
        </ol>
        <Link href="/batches-and-timetable" className={s.action}>See a sample week <ArrowUpRight /></Link>
      </section>
      <StudentDay />
      <section className={s.teacher} id="gaurav-sir">
        <figure>
          <Image src="/brand/gaurav-sir.webp" alt="Gaurav Sir" width={178} height={205} unoptimized />
          <figcaption>Gaurav Sir</figcaption>
        </figure>
        <div>
          <h2>Meet Gaurav Sir</h2>
          <p>Gaurav Sir teaches maths in Kanpur. He has 15 years of teaching experience and was selected in SSC CGL and UPSI.</p>
          <Link href="/gaurav-sir" className={s.action}>See how he teaches <ArrowUpRight /></Link>
        </div>
      </section>
      <section className={c.reviews} id="reviews">
        <div>
          <h2>What students say on Google</h2>
          <p>{centre.rating} stars from {centre.reviews} reviews</p>
        </div>
        <div>
          <blockquote>“magician of Maths”</blockquote>
          <blockquote>“Although he knows every shortcut and trick for any sum … he asks every student to go thru the basic of each chapter”</blockquote>
        </div>
      </section>
      <section className={c.steps} id="admission">
        <h2>Admission in 4 steps</h2>
        <ol>
          <li><strong>Choose your exam</strong>Read the <Link href="/exams">exam guide</Link> and check the qualification for your post.</li>
          <li><strong>Try a class</strong><Link href="/contact#enquiry">Book a free demo class</Link> and confirm the time by phone.</li>
          <li><strong>Send your details</strong>Enter your name and mobile number. Leave the batch open if you’re unsure.</li>
          <li><strong>Confirm with the centre</strong>Check the timings and fees. Once enrolled, ask for student and parent logins.</li>
        </ol>
        <Link href="/register" className={s.action}>Request admission <ArrowUpRight /></Link>
      </section>
      <ParentQuestions />
    </Site>
  );
}
