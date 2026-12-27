import { MapPin } from "lucide-react";
import { Enquiry } from "@/components/intro/enquiry";
import intro from "@/components/intro/intro.module.css";
import { centre } from "@/components/intro/centre";
import { Site, PhoneLink, Questions } from "@/components/pages/site";
import Link from "@/components/ui/link";
import s from "./contact.module.css";

export const metadata = { title: `Contact us in ${centre.city}`, description: "Call Gaurav Classes in Kanpur for directions, fees and batch timings, or request a free demo class.", robots: { index: true, follow: true } };

function Telephone() {
  return (
    <svg viewBox="0 0 560 500" className={s.phone} aria-hidden>
      <defs>
        <linearGradient id="redPlastic" x2=".24" y2="1">
          <stop stopColor="#ff9868" /><stop offset=".22" stopColor="#ff4521" />
          <stop offset=".7" stopColor="#d91e0d" /><stop offset="1" stopColor="#941205" />
        </linearGradient>
        <linearGradient id="dial" x2=".8" y2="1">
          <stop stopColor="#fffae5" /><stop offset=".5" stopColor="#f6c468" /><stop offset="1" stopColor="#f09024" />
        </linearGradient>
      </defs>
      <path fill="var(--gold)" d="M68 414 92 299 6 272l105-62-61-104 138 21L202 5l85 81L371 5l5 131 147-26-71 119 97 61-109 32 21 108Z" />
      <g transform="rotate(-9 280 250)">
        <path fill="none" stroke="#052d24" strokeWidth="11" d="M129 141C2 137 26 368 71 357c49-13 18-92-24-51-82 81 37 180 126 95" />
        <path fill="#4c1914" d="M110 380h361v34q-1 27-42 27H149q-39-1-39-27Z" />
        <path fill="url(#redPlastic)" d="M153 237q10-30 43-30h194q33 0 43 30l44 147q8 37-34 37H136q-44 0-34-37Z" />
        <path fill="#ac170a" d="M175 235v-58q0-22 24-22t22 24v21h142v-21q0-24 24-24t22 22v58Z" />
        <path fill="url(#redPlastic)" d="M166 230q4-15 21-15h211q17 0 21 15l32 115q5 26-26 26H156q-26 0-21-26Z" />
        <g transform="translate(292 296) scale(1 .84)">
          <circle r="106" cy="9" fill="#850d06" />
          <circle r="103" fill="url(#dial)" stroke="#fff2c1" strokeWidth="4" />
          {Array.from({length: 10}, (_, i) => <circle key={i} cy="-77" r="15" fill="#7d1509" stroke="#fff2c1" strokeWidth="3" transform={`rotate(${i * 33 - 270})`} />)}
          <circle r="53" fill="var(--green)" stroke="var(--paper)" strokeWidth="4" />
          <text y="21" textAnchor="middle" fill="var(--paper)">GC</text>
        </g>
        <g className={s.receiver}>
          <path fill="#7e1005" d="M102 126q42-48 82-26l24 54q8 27-39 46t-74-1q-20-39 7-73m372-6q-42-48-82-26l-23 54q-8 27 39 46t74-1q20-39-8-73" />
          <path fill="url(#redPlastic)" d="M88 164q1-79 77-91 125-28 250 0 75 12 76 91-35 29-119-3l-10-29q-78-13-144 0l-11 29q-73 31-119 3Z" />
          <path d="M111 133q7-35 56-44 65-13 131-12m116 11q29 6 42 23" fill="none" stroke="#ffb691" strokeLinecap="round" strokeWidth="8" />
          <path fill="var(--green)" d="M107 75 46 45l13-16Zm27-23-16-46 18-2Zm319 19 43-57 14 15Zm15 14 63-20 3 18Z" />
        </g>
      </g>
    </svg>
  );
}

export default function ContactPage() {
  return (
    <Site course>
      <div className={s.contact}>
        <h1>Call us</h1>
        <Telephone />
        <div className={s.numbers}>
          <p>{centre.city}, call for directions before you visit. Ask us about class times and fees.</p>
          <PhoneLink /><PhoneLink index={1} />
          <a className={intro.action} href="https://www.google.com/maps/search/?api=1&query=Gaurav+Classes+Kanpur"><MapPin />Search Google Maps</a>
        </div>
      </div>
      <Enquiry />
      <Questions items={[
        ["What should I ask about a course?", <>Tell us which exam you’re preparing for and when you can attend. Ask about the next batch, fees and how to join <Link href="/gaurav-sir">Gaurav Sir’s classes</Link>.</>],
        ["Can I request admission online?", <>Yes. Send your name and number on the <Link href="/register">admission form</Link>. The centre will call you to confirm.</>],
        ["How do I get my login?", <>Ask the centre for your student or parent login. See what you can do in the <Link href="/student-app">student app</Link>.</>],
      ]} />
    </Site>
  );
}
