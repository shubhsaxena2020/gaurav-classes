import { Site } from "@/components/intro/site";
import { ParentQuestions } from "@/components/intro/parent-questions";
import c from "@/components/intro/coaching.module.css";

export const metadata = {
  title: "Frequently asked questions",
  description: "Answers for parents about classes, admission, attendance, test results and fee receipts at Gaurav Classes, Kanpur.",
  robots: { index: true, follow: true },
};

export default function FAQ() {
  return (
    <Site>
      <div className={c.banner}><h1>Admissions FAQ</h1></div>
      <ParentQuestions />
    </Site>
  );
}
