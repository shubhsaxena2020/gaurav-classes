import { Course, Problem } from "@/components/intro/course";
import { Blackboard } from "./blackboard";

export const metadata = {
  title: "TGT coaching in Kanpur",
  description: "Explore the Trained Graduate Teacher recruitment process using the KVS and NVS example, and correct a classroom equation.",
};

export default function TeacherExamPage() {
  return (
    <Course name="TGT"
      intro="Preparing to be a Trained Graduate Teacher? Try a classroom maths problem with Gaurav Classes, Kanpur."
      artwork={<g transform="rotate(8 300 270)">
        <rect x="30" y="87" width="540" height="375" rx="20" fill="#ffce30" />
        <rect x="43" y="100" width="514" height="349" rx="11" fill="#126253" />
        <g stroke="#fff3d6" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round">
          <path d="m76 238 89-95v95Zm65 0v-23h23M467 146l52 52m0-52-52 52M76 362h50m-25-25v50M467 349h52m-52 22h52" />
        </g>
        <path stroke="#fff3d6" strokeWidth="14" d="M75 441h49m8 0h25" />
      </g>}
      lesson={<>
        <Problem title="Mark the work">A pupil solves 2(x + 3) = 14 on the board. Select the first incorrect line, then see how to explain the mistake.</Problem>
        <Blackboard />
      </>}
      notice={["KVS and NVS recruitment 01/2025 (PDF)", "https://www.cbse.gov.in/CBSENew/documents/Detailed_Notification_KVS_NVS_2025_13112025.pdf"]}
      faq={["Is there one exam for every TGT job?", "No. TGT is a teaching post. Different recruiting bodies set their own subject requirements, qualifications and selection stages. Start with the organisation and subject you want to teach."]}>
      <div>
        <h2>Teaching posts</h2>
        <p>For one example, look at the joint recruitment for Kendriya Vidyalaya Sangathan and Navodaya Vidyalaya Samiti. Its TGT selection process includes two tiers and an interview.</p>
      </div>
      <dl>
        <dt>Tier 1 · General skills</dt><dd>Revise reasoning, number skills, basic computing, general knowledge, English and another Indian language from the listed options.</dd>
        <dt>Tier 2 · Your subject</dt><dd>Use the syllabus for the subject you intend to teach. Practise writing clear explanations as well as solving objective questions.</dd>
        <dt>Interview preparation</dt><dd>Take a familiar topic and explain it aloud. Prepare a second example for a learner who finds the first one difficult.</dd>
      </dl>
    </Course>
  );
}
