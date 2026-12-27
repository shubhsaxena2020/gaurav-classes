import { Course, Problem } from "@/components/intro/course";
import { Platform } from "./platform";
import s from "./platform.module.css";

export const metadata = {
  title: "Railway coaching in Kanpur",
  description: "See the RRB NTPC undergraduate exam route and practise the classic train and platform problem.",
};

export default function RailwayPage() {
  return (
    <Course name="Railway"
      intro="Get ready for Railway Recruitment Board exams in Kanpur. Start with a train, a platform and a question about distance."
      artwork={<>
        <path d="M72 367V225a217 217 0 0 1 434 0v142Z" fill="#f47229" />
        <path d="M58 535 474 302M153 540l330-234" stroke="#15396a" strokeWidth="9" />
        <path d="m126 467 82 35m-16-70 68 27m-12-58 67 26m-11-51 42 14" stroke="#15396a" strokeWidth="10" />
        <path d="M405 180 600 98l-190 109Zm12 66 176-39-178 60Z" fill="#fff3d6" />
        <path stroke="#fff3d6" strokeWidth="21" strokeLinecap="round" d="M20 159h133M35 193h56m360 189h120" />
      </>}
      lesson={<>
        <Problem title="Clear the platform">A 120 m train travels at 15 m/s. Its nose reaches a 180 m platform at zero seconds. Move the clock to the moment the last carriage clears the platform.</Problem>
        <Platform />
      </>}
      notice={["RRB NTPC undergraduate notice (PDF)", "https://www.rrbcdg.gov.in/uploads/2025/07-NTPCUG/072025NTPCUG-CEN.pdf#page=19"]}
      faq={["Do all NTPC posts have a typing test?", "No. The undergraduate notice lists a typing skill test for specific clerical posts. Look up the stages against the exact post you want."]}>
      <div>
        <h2>RRB NTPC</h2>
        <p>NTPC stands for Non-Technical Popular Categories. The undergraduate recruitment notice lists two computer-based tests, followed by further checks that depend on the post.</p>
      </div>
      <div className={s.line}>
        <h3>Mathematics</h3>
        <p>Work through speed, time and distance. Write the units at every step, especially when converting km/h to m/s.</p>
        <h3>Reasoning</h3>
        <p>Use number series, analogies and short puzzles to practise spotting a rule and checking it against every clue.</p>
        <h3>General awareness</h3>
        <p>Read about India’s geography, history, transport systems, general science and current events.</p>
      </div>
    </Course>
  );
}
