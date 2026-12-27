import { Course, Problem } from "@/components/intro/course";
import { Field } from "./field";

export const metadata = {
  title: "NDA coaching in Kanpur",
  description: "Explore the UPSC NDA and NA written papers and use a field diagram to practise trigonometry.",
};

export default function NDAPage() {
  return (
    <Course name="NDA"
      intro="Prepare for the National Defence Academy exam in Kanpur. Take trigonometry into the field with a surveying problem."
      artwork={<>
        <path d="M0 347 177 60l119 198L419 83l181 264v105H0Z" fill="#78a853" />
        <path d="m105 177 72-117 76 127-53-35-33 27-27-33Zm246 3 68-97 70 102-41-19-31 13-18-28Z" fill="#fff3d6" />
        <path d="m0 419 101-109 81 38 127-80 99 58 51-59 141 144v76H0Z" fill="#346541" />
        <path d="M49 510q101-103 260-59t241-92" stroke="#ffce30" strokeDasharray="16 12" strokeWidth="10" />
      </>}
      lesson={<>
        <Problem title="Find the angle">A tower stands 30 m tall on level ground. At which marker will a sightline from ground level to the top make a 45° angle with the ground?</Problem>
        <Field />
      </>}
      notice={["UPSC NDA and NA (I) 2026 notice (PDF)", "https://www.upsc.gov.in/uploads/2026/05/National-Defence-Academy-and-Naval-Academy-Examination-I-2026-Notice-E.pdf#page=18"]}
      faq={["Do the wings have different subject requirements?", "Yes. For example, UPSC specifies Physics, Chemistry and Mathematics at 10+2 for the Air Force and Naval wings. Check the educational and physical requirements for your own choice of wing."]}>
      <div>
        <h2>Two papers</h2>
        <p>The Union Public Service Commission conducts the National Defence Academy and Naval Academy examination. Candidates who qualify in the written exam go on to Services Selection Board testing and interview.</p>
      </div>
      <dl>
        <dt>Mathematics</dt><dd>Build up from algebra and trigonometry to coordinate geometry, calculus, vectors and probability. Sketch each triangle before choosing a ratio.</dd>
        <dt>General Ability Test · English</dt><dd>Read for comprehension and practise grammar, vocabulary and usage.</dd>
        <dt>General Ability Test · General knowledge</dt><dd>Cover physics, chemistry, general science, history, geography and current events. Link places you read about to a map.</dd>
      </dl>
    </Course>
  );
}
