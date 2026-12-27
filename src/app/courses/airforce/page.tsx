import { Course, Problem } from "@/components/intro/course";
import { Airspeed } from "./airspeed";
import s from "./airspeed.module.css";

export const metadata = {
  title: "Airforce coaching in Kanpur",
  description: "Compare Agniveervayu subject groups and try a physics problem on uniform acceleration.",
};

export default function AirforcePage() {
  return (
    <Course name="Airforce"
      intro="Explore the Indian Air Force Agniveervayu test in Kanpur. Try a physics problem at the controls of an aircraft."
      artwork={<>
        <circle cx="301" cy="267" r="227" fill="#78c6f2" />
        <path d="M87 358 577 26 178 361Zm146-8L580 83 266 356Z" fill="#fff3d6" />
        <path d="M20 219q0-35 43-35 3-48 51-48 37 0 51 36 63-9 63 47Zm312 210q0-32 37-32 2-69 66-69 42 0 58 45 62-22 73 56Z" fill="#fff3d6" />
        <path d="M530 247h50M21 263h72m386 211h62" stroke="#ffce30" strokeWidth="9" strokeLinecap="round" />
      </>}
      lesson={<>
        <Problem title="Set the thrust">A 2,000 kg aircraft needs to accelerate at 3 m/s². With 2,000 N of drag acting against it, how much forward thrust does it need? Adjust the thrust to hit the target.</Problem>
        <Airspeed />
      </>}
      notice={["Agniveervayu 01/2027 notice (PDF)", "https://cdn.s3waas.gov.in/s32a084e55c87b1ebcdaad1f62fdbbac8e/uploads/2026/01/17692725028305.pdf#page=7"]}
      faq={["Can I take both subject groups?", "The 01/2027 intake notice describes a combined test covering both groups. Check the qualifications for your chosen option in the current intake notice."]}>
      <div>
        <h2>Agniveervayu</h2>
        <p>Check your subject group before choosing practice papers. The Air Force notice describes these two routes for the online test and an option covering both.</p>
      </div>
      <div className={s.routes}>
        <article><h3>Science subjects</h3><p>Study physics, mathematics and English at 10+2 level. Try sketching force diagrams before substituting numbers into a formula.</p></article>
        <article><h3>Other than science</h3><p>Prepare English, reasoning and general awareness. Give yourself time to practise both short passages and logical puzzles.</p></article>
      </div>
    </Course>
  );
}
