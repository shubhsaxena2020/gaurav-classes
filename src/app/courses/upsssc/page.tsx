import { Course, Problem } from "@/components/intro/course";
import { Register } from "./register";
import s from "./register.module.css";

export const metadata = {
  robots: { index: true, follow: true },
  title: "UPSSSC coaching in Kanpur",
  description: "Understand the role of the UPSSSC Preliminary Eligibility Test and try a sample data interpretation exercise.",
};

export default function UPSSSCPage() {
  return (
    <Course name="UPSSSC"
      intro="The Uttar Pradesh Subordinate Services Selection Commission uses the Preliminary Eligibility Test for Group C recruitment. See where PET fits."
      artwork={<g transform="rotate(-12 300 270)">
        <rect x="70" y="64" width="446" height="423" rx="22" fill="#13866e" />
        <rect x="72" y="71" width="431" height="414" rx="14" fill="#fff3d6" />
        <path stroke="#90cbbd" strokeWidth="4" d="M74 133h428M74 181h428M74 229h428M74 277h428M74 325h428M74 373h428M74 421h428" />
        <path d="M127 71v414" stroke="#ef5943" strokeWidth="3" />
        <path d="M501 126h42v76h-42Z" fill="#d72814" /><path d="M501 214h42v76h-42Z" fill="#ffce30" />
      </g>}
      lesson={<>
        <Problem title="Read the register">Three desks received different numbers of files. Which desk cleared the highest percentage of its files? Select a row to check the calculation.</Problem>
        <Register />
      </>}
      notice={["UPSSSC PET 2025 notice (PDF, Hindi)", "https://upsssc.gov.in/ViewPdf.aspx?tOQhA8AoFpWAWZlP+1jpvDH+Y6wRxaLDiEEoQsPJaag="]}
      faq={["Where can I find the requirements for my post?", <>Open the advertisement for that post on the <a href="https://upsssc.gov.in/">UPSSSC website</a>. Check which PET cycle it refers to and the qualifications it requires.</>]}>
      <div className={s.files}>
        <article><h3>Maths and reasoning</h3><p>Compare values in tables and graphs. Practise percentages, calendar problems and coding questions.</p></article>
        <article><h3>Languages and general studies</h3><p>Read Hindi passages, revise English grammar and study Indian history, geography and current affairs.</p></article>
      </div>
    </Course>
  );
}
