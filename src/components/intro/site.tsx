import type { ReactNode } from "react";
import localFont from "next/font/local";
import { ArrowUp, ArrowUpRight, Phone, Plus } from "lucide-react";
import { MobileMenu } from "./mobile-menu";
import Link from "@/components/ui/link";
import { centre } from "./centre";
import s from "./intro.module.css";

const poster = localFont({ src: "./anton.woff2", variable: "--poster", display: "swap" });
const script = localFont({ src: "./caveat.woff2", variable: "--script", display: "swap", weight: "700" });

function Mark() {
  return (
    <Link className={s.mark} href="/" aria-label="Gaurav Classes home">
      <svg viewBox="0 0 105 67" fill="currentColor" aria-hidden>
        <g transform="translate(18 0) skewX(-15)">
          <path d="M45 20H30l.4-4q.1-4-4.4-4t-5 5l-1 23q0 5 4.7 5 5 0 5.3-5l.4-6H24l.6-10H46l-1.2 26Q35 55 22 55 3 55 4 40L5 17Q6 1 28 1q19 0 17.4 15ZM88 22H72l.3-5q.3-5-4-5-5 0-5.3 6l-1 21q-.3 5 4.5 5 5 0 5.3-6l.3-9H88l-.5 9Q87 54 65 54 45 54 46 38l1-19Q48 1 70 1q20 0 18 16Z"/>
        </g>
        <path d="M1 59Q43 52 94 56 55 58 0 67Z"/>
      </svg>
      <span>Gaurav<br />Classes</span>
    </Link>
  );
}

const links = [
  ["Courses", "/#courses"], ["Gaurav Sir", "/gaurav-sir"],
  ["Results", "/results"], ["Study store", "/store"], ["Contact", "/contact"],
];

function Navigation() {
  return (
    <header className={s.header} id="top">
      <a href="#main" className={s.skip}>Skip to content</a>
      <Mark />
      <nav className={s.links} aria-label="Main">
        {links.map(([name, href]) => <Link key={href} href={href}>{name}</Link>)}
      </nav>
      <div className={s.actions}>
        <Link href="/login" className={s.sign}>Sign in</Link>
        <Link href="/register" className={s.action}>Admission <ArrowUpRight /></Link>
        <MobileMenu>
          {[["Home", "/"], ...links, ["Student app", "/student-app"], ["Demo", "/demo"], ["Sign in", "/login"]].map(([name, href]) =>
            <Link href={href} key={href}>{name}<ArrowUpRight /></Link>)}
          <PhoneLink />
        </MobileMenu>
      </div>
    </header>
  );
}

export function PhoneLink({ index = 0 }) {
  const number = centre.phones[index];
  return <a className={s.phone} href={`tel:+91${number}`}><Phone aria-hidden />{number.slice(0, 5)} {number.slice(5)}</a>;
}

export function Questions({ items, help }: { items: [string, ReactNode][]; help?: ReactNode }) {
  return (
    <section className={s.questions}>
      <div><h2>FAQs</h2>{help}</div>
      <div>
        {items.map(([question, answer]) => (
          <details key={question}>
            <summary>{question}<Plus aria-hidden /></summary>
            <p>{answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer id="contact" className={s.footer}>
      <div className={s.footHead}>
        <div>
          <h2>Talk to us</h2>
          <p>Call Gaurav Classes, {centre.city} for directions, batch timings and fees.</p>
        </div>
        <div><PhoneLink /><PhoneLink index={1} /></div>
      </div>
      <div className={s.footLinks}>
        <Mark />
        <nav aria-label="Footer">
          {links.map(([name, href]) => <Link href={href} key={href}>{name}</Link>)}
          <Link href="/student-app">Student app</Link>
          <Link href="/demo">Demo</Link>
          <Link href="/register">Admission</Link>
          <Link href="/login">Sign in</Link>
        </nav>
        <a href="#top" aria-label="Back to top"><ArrowUp /></a>
      </div>
    </footer>
  );
}

export function Site({ children, course = false }: { children: ReactNode; course?: boolean }) {
  return (
    <div className={`${s.site} ${poster.variable} ${script.variable} ${course ? s.course : ""}`}>
      <style href="gc-course-transitions" precedence="default">
        {"@media (prefers-reduced-motion: no-preference) { @view-transition { navigation: auto; } }"}
      </style>
      <Navigation />
      <main id="main">{children}</main>
      <Footer />
    </div>
  );
}
