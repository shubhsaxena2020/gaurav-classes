import { Questions } from "./site";
import { Admissions } from "./admissions";

const questions: [string, string][] = [
  ["Which course should my child join?", "Start with the post your child wants and their highest qualification. Compare the exams, then check the current recruitment notice. Call the centre if you are deciding between two courses."],
  ["Can we attend a class before joining?", "Yes. Request a free demo class with your mobile number and exam. Wait for the centre to confirm a time before you travel."],
  ["How much are the fees?", "Ask the centre for the fee for your batch, what it covers and when payments are due. You do not pay when sending an admission request."],
  ["When does the next batch start?", "Call with your exam and preferred time. The weekly timetable here is a sample. The centre will confirm the start date and class times."],
  ["What if my child misses a class?", "Look in the student app for notes or a recording shared by the teacher. Ask the centre about the missed topic if nothing has been posted."],
  ["How can I check attendance and marks?", "Ask the centre for a parent login linked to your child. Sign in on your phone to see attendance and test marks after the teacher releases them."],
  ["Where can I find fee receipts?", "Sign in with your parent login and open the fees section. Check the receipt number and amount against your payment. Call the centre if a payment is missing."],
  ["Does admission include the exam application?", "No. Apply separately through the recruiting body. Each course page links to an official notice so you can check the rules for your post."],
  ["Where is Gaurav Classes?", "Kanpur, call for directions. Please confirm the location and the time of your visit with the centre before setting out."],
];

export function ParentQuestions() {
  const schema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: questions.map(([name, text]) => ({
      "@type": "Question", name, acceptedAnswer: { "@type": "Answer", text },
    })),
  };
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema).replace(/</g, "\\u003c") }} />
      <Questions title="Questions parents ask" items={questions} help={<Admissions />} />
    </>
  );
}
