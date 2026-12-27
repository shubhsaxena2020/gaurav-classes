import { Course, Problem } from "@/components/intro/course";
import { Passbook } from "./passbook";

export const metadata = {
  title: "Bank coaching in Kanpur",
  description: "Explore the IBPS PO preliminary exam and work out simple interest in a sample passbook.",
};

export default function BankPage() {
  return (
    <Course name="Bank"
      intro="Preparing for bank exams in Kanpur? Try a simple interest problem, then see what the IBPS PO preliminary exam covers."
      artwork={<>
        <circle cx="300" cy="267" r="236" fill="#ffce30" />
        <g stroke="#fff3d6" strokeWidth="8">
          <circle cx="300" cy="267" r="215" strokeDasharray="4 15" />
          <path d="M38 118q48 0 48-52 0 52 48 52-48 0-48 52 0-52-48-52ZM466 405q42 0 42-48 0 48 42 48-42 0-42 48 0-48-42-48Z" />
        </g>
      </>}
      lesson={<>
        <Problem title="Grow the deposit">A ₹5,000 deposit earns ₹800 in simple interest over two years. Set the annual rate that gets the balance to ₹5,800.</Problem>
        <Passbook />
      </>}
      notice={["IBPS PO/MT XV notice (PDF)", "https://www.ibps.in/wp-content/uploads/Detailed-Notification_CRP-PO-XV.pdf"]}
      faq={["What does PO stand for?", "Probationary Officer. IBPS runs a common recruitment process for participating banks. Check which banks and vacancies are included in your notice."]}>
      <div>
        <h2>IBPS PO prelims</h2>
        <p>The Institute of Banking Personnel Selection runs preliminary and main online exams for Probationary Officer recruitment. Start with these three areas for the prelims.</p>
      </div>
      <dl>
        <dt>Quantitative aptitude</dt>
        <dd>Translate money problems into ratios and percentages. Work out what one per cent represents before you multiply.</dd>
        <dt>Reasoning ability</dt>
        <dd>Draw the positions in a seating puzzle. Mark what you know for certain before testing the other possibilities.</dd>
        <dt>English language</dt>
        <dd>Read a short passage and find the sentence that supports each answer. Check how a word changes meaning in context.</dd>
      </dl>
    </Course>
  );
}
