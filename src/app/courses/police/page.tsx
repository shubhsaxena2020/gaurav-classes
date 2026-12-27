import { Course, Problem } from "@/components/intro/course";
import { Junctions } from "./junctions";

export const metadata = {
  title: "Police coaching in Kanpur",
  description: "Practise direction sense with a street map and explore the UP Police Sub-Inspector written exam.",
};

export default function PolicePage() {
  return (
    <Course name="Police"
      intro="Work on direction sense for UP Police with a street puzzle. In Kanpur, you can study with Gaurav Sir, who cleared UPSI."
      artwork={<>
        <path fill="#fff3d6" d="M25 133 179 27l205 74 172-71 20 368-160 103-207-62-168 76Z" />
        <path stroke="#edb47e" strokeWidth="21" d="m108 81 14 217 85 134M45 374l233-129 262-39M307 85l-23 162 125 241M419 431l144-84" />
        <path d="M64 181h144l80 114h173V126h63" stroke="#dc3d1e" strokeDasharray="18 11" strokeWidth="10" />
        <path d="M530 54c-55 0-56 52 0 103 56-51 55-103 0-103Z" fill="#dc3d1e" />
        <circle cx="530" cy="88" r="14" fill="#fff3d6" />
      </>}
      lesson={<>
        <Problem title="Which junction?">From Start, walk two blocks north. Turn right and walk three blocks. Turn right again and walk one block. Tap your final junction.</Problem>
        <Junctions />
      </>}
      notice={["UP Police SI notice (PDF, Hindi)", "https://uppbpb.gov.in/FilesUploaded/Notice/SI_vigyapti_202567e84cf2-8d04-4072-bdbc-56f3c8e1ccbe.pdf#page=29"]}
      faq={["Is the written test the only stage?", "No. UP Police SI recruitment also includes document verification, physical standards and a physical efficiency test. Read the current rules for your category and post."]}>
      <div>
        <h2>UP Police SI</h2>
        <p>For the Civil Police Sub-Inspector exam, divide your written preparation into language, law, numbers and reasoning.</p>
      </div>
      <dl>
        <dt>General Hindi</dt><dd>Practise grammar, vocabulary and passage comprehension.</dd>
        <dt>Law and general knowledge</dt><dd>Study basic law, the Constitution and current affairs. Keep a separate list of Uttar Pradesh topics.</dd>
        <dt>Numerical and mental ability</dt><dd>Compare ratios and percentages, estimate answers and check how quickly you can simplify a calculation.</dd>
        <dt>Mental aptitude and reasoning</dt><dd>Follow directions, compare sequences and draw a quick diagram for questions about relationships.</dd>
      </dl>
    </Course>
  );
}
