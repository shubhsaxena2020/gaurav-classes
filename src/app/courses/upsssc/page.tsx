import { Course, Problem } from "@/components/intro/course";
import { Register } from "./register";
import s from "./register.module.css";

export const metadata = {
  title: "UPSSSC coaching in Kanpur",
  description: "Understand the role of the UPSSSC Preliminary Eligibility Test and try a sample data interpretation exercise.",
};

export default function UPSSSCPage() {
  return (
    <Course name="UPSSSC"
      intro="Preparing for a Uttar Pradesh government post? Get to know the PET and try reading a file register with a maths teacher’s eye."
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
      notice={["UPSSSC PET 2025 notice (PDF, Hindi)", "https://upidadv.up.gov.in/upload/PublicationRequest/168413/UPSSSCLKO070525Notice638822208905855378.pdf"]}
      faq={["Where can I find the requirements for my post?", <>Open the advertisement for that post on the <a href="https://upsssc.gov.in/">UPSSSC website</a>. Check which PET cycle it refers to and the qualifications it requires.</>]}>
      <div>
        <h2>Where PET fits</h2>
        <p>The Uttar Pradesh Subordinate Services Selection Commission uses the Preliminary Eligibility Test in a two-stage recruitment system. Keep the two notices separate when planning your preparation.</p>
      </div>
      <div className={s.files}>
        <article><h3>The PET notice</h3><p>Use this to check eligibility for the preliminary test, how to apply and the syllabus for that cycle.</p></article>
        <article><h3>The post notice</h3><p>Read the requirements for the job you want. Check how PET is used and what you need to do for the next examination.</p></article>
      </div>
    </Course>
  );
}
