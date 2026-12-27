import { ArrowUpRight } from "lucide-react";
import Link from "@/components/ui/link";
import { Site } from "@/components/intro/site";
import s from "@/components/intro/intro.module.css";
import c from "@/components/intro/coaching.module.css";

export const metadata = {
  title: "Batches and timetable in Kanpur",
  description: "See a sample week of maths classes, live revision, practice and tests. Call Gaurav Classes for current batch times and fees.",
  robots: { index: true, follow: true },
};

const week = [
  ["Mon", "8–9 am", "Class", "Convert fractions into percentages."],
  ["Tue", "8–9 am", "Practice", "Find discounts on marked prices."],
  ["Wed", "8–9 am", "Class", "Compare two successive price changes."],
  ["Thu", "5–6 pm", "Live revision", "Work through interest questions together."],
  ["Fri", "8–9 am", "Timed test", "Try a mixed set without notes."],
  ["Sat", "8–9 am", "Doubts", "Bring your working and correct the steps you missed."],
];

export default function Timetable() {
  return (
    <Site>
      <div className={c.banner}>
        <h1>Batches &amp; timetable</h1>
        <p>Ask the centre for the next start date, available times and fees for your exam.</p>
        <Link href="/contact" className={s.action}>Check batch times <ArrowUpRight /></Link>
      </div>
      <section className={c.schedule}>
        <span className={s.sample}>Sample</span>
        <h2>A week of percentages</h2>
        <p>These times are examples. Already enrolled? <Link href="/login">Sign in for your timetable</Link>.</p>
        <table>
          <caption className="sr-only">Sample weekly maths timetable</caption>
          <thead><tr><th>Day</th><th>Time</th><th>Session</th></tr></thead>
          <tbody>{week.map(([day, time, title, task]) => (
            <tr key={day}><th scope="row">{day}</th><td>{time}</td><td><strong>{title}</strong> {task}</td></tr>
          ))}</tbody>
        </table>
      </section>
    </Site>
  );
}
