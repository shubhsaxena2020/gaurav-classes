import { Site } from "@/components/intro/site";
import { PrintSheets } from "./print";
import c from "@/components/intro/coaching.module.css";

export const metadata = {
  title: "Free maths study material",
  description: "Print free maths revision sheets on percentages, simple interest, ratios and speed with worked examples and practice answers.",
  robots: { index: true, follow: true },
};

const sheets = [
  {
    title: "Percentages",
    rule: "Percentage change = (change ÷ original value) × 100",
    tip: "Use the starting value as the denominator. After the first change, use the new value for the next calculation.",
    example: "A ₹500 bag costs 20% more, then sells at 20% off. The increase is ₹100. The discount is 20% of ₹600, or ₹120. The final price is ₹480, a 4% fall.",
    question: "A price falls from ₹800 to ₹680. What is the discount percentage?",
    answer: "₹120 ÷ ₹800 × 100 = 15%.",
  },
  {
    title: "Ratio and shares",
    rule: "One part = total ÷ sum of the ratio terms",
    tip: "Add the terms only when the given amount is the total. If you know the difference between two shares, divide it by the difference in parts instead.",
    example: "Split ₹720 in the ratio 3 : 5. There are 8 parts, so one part is ₹90. The shares are ₹270 and ₹450. They add up to ₹720.",
    question: "Two shares are in the ratio 4 : 7 and differ by ₹150. Find the larger share.",
    answer: "3 parts = ₹150. Each part is ₹50, so 7 parts = ₹350.",
  },
  {
    title: "Speed and distance",
    rule: "Speed = total distance ÷ total time",
    tip: "Multiply km/h by 5/18 to get m/s. Multiply m/s by 18/5 to get km/h. For a train passing a platform, add both lengths.",
    example: "A 150 m train crosses a 100 m platform at 54 km/h. Its speed is 54 × 5/18 = 15 m/s. Crossing time = 250 ÷ 15 = 16⅔ seconds.",
    question: "A bus covers 60 km at 30 km/h and returns at 60 km/h. Find its average speed.",
    answer: "The trip takes 2 + 1 = 3 hours. Average speed = 120 ÷ 3 = 40 km/h.",
  },
  {
    title: "Simple interest",
    rule: "Interest = principal × annual rate (%) × years ÷ 100",
    tip: "Use the original principal for every year. Convert months to years by dividing by 12. Add the interest to the principal to get the final amount.",
    example: "₹8,000 at 6% per year earns ₹480 in one year. For nine months, interest = ₹480 × 9/12 = ₹360. The amount is ₹8,360.",
    question: "₹4,000 grows to ₹4,600 in three years at simple interest. Find the annual rate.",
    answer: "Interest per year = ₹600 ÷ 3 = ₹200. Rate = 200 ÷ 4,000 × 100 = 5%.",
  },
];

export default function Material() {
  return (
    <Site>
      <div className={c.banner}>
        <h1>Free study material</h1>
        <p>Four maths revision sheets. Cover the answer and try the last question on each sheet yourself.</p>
        <PrintSheets />
      </div>
      <div className={c.sheets}>
        {sheets.map(sheet => (
          <article key={sheet.title}>
            <h2>{sheet.title}</h2>
            <p className={c.rule}>{sheet.rule}</p>
            <p>{sheet.tip}</p>
            <p><strong>Worked example</strong> {sheet.example}</p>
            <p><strong>Your turn</strong> {sheet.question}</p>
            <p className={c.answer}><strong>Answer</strong> {sheet.answer}</p>
          </article>
        ))}
      </div>
    </Site>
  );
}
