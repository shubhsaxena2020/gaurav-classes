import { attendancePercent, LOW_ATTENDANCE_PERCENT } from "@/server/attendance";
import { formatDate } from "@/lib/money";
import type { Row } from "../datasets/base";
import { readableMonths, type Block } from "./spec";

type Student = {
  name: string; batch: string; month: string;
  attendance: { month: string; present: number; late: number; leave: number; medical: number; absent: number }[];
  tests: Row[]; topics: Row[]; homework: { status: string }[];
  fees?: { total: number; paid: number; balance: number; next_due: string | null };
};

const percent = (score: number, max: number) => max > 0 ? Math.round(score * 1000 / max) / 10 : null;
const short = (value: string, n: number) => value.length <= n ? value : value.slice(0, n - 1) + "…";

// Both a single report and a batch pass these blocks to the same PDF renderer.
export function studentPage(s: Student): Block[] {
  const attendance = (a: Student["attendance"][number]) => attendancePercent(a.present, a.late, a.absent, a.leave, a.medical);
  const a = s.attendance.find(r => r.month === s.month);
  const rate = a ? attendance(a) : null;
  const blocks: Block[] = [
    { type: "heading", text: s.name },
    { type: "paragraph", text: s.batch + "   ·   " + readableMonths(s.month) + "   ·   Student progress" },
    { type: "heading", text: "Attendance" },
    { type: "stats", items: [
      { label: "Attendance", value: rate, unit: "percent" },
      { label: "Present or late", value: a ? a.present + a.late : null, unit: "number" },
      { label: "Absent", value: a?.absent ?? null, unit: "number" },
    ] },
  ];
  const history = s.attendance.flatMap(r => attendance(r) == null ? [] : [readableMonths(r.month) + "   " + attendance(r) + "%"]);
  if (history.length > 1) blocks.push({ type: "paragraph", text: history.join("       /       ") });
  if (rate == null || rate < LOW_ATTENDANCE_PERCENT) blocks.push({ type: "paragraph", text: rate == null ?
    "No attendance recorded this month." : "Ask your teacher which missed lessons to cover first." });

  if (s.tests.length) {
    const latest = s.tests.slice(-12).reverse();
    blocks.push({ type: "table", title: "Released tests", basis: s.tests.length > 12 ? "Latest 12 of " + s.tests.length : "",
      columns: [{ key: "test", label: "Test", type: "text" }, { key: "score", label: "Marks", type: "text" },
        { key: "percent", label: "Score", type: "percent" }, { key: "average", label: "Batch average", type: "percent" }],
      rows: latest.map(t => [short(String(t.test), 33), t.score + " / " + t.maximum,
        percent(Number(t.score), Number(t.maximum)), t.batch_average == null ? null : percent(Number(t.batch_average), Number(t.maximum))]) });
    const topics = Map.groupBy(s.topics.filter(t => t.topic && Number(t.maximum) > 0), t => t.subject + " · " + t.topic);
    const practice = [...topics].map(([name, rows]) => ({ name, rate: percent(rows.reduce((n, r) => n + Number(r.score), 0),
      rows.reduce((n, r) => n + Number(r.maximum), 0))! })).filter(t => t.rate < 100).sort((a, b) => a.rate - b.rate).slice(0, 2);
    for (const [i, t] of practice.entries()) {
      const score = t.rate < 0 ? "Marks deducted for a wrong answer" : t.rate + "%";
      blocks.push({ type: "paragraph", text: short(t.name, 38) + "   ·   " + score +
        (i ? "   ·   Try a similar question with your teacher." : "   ·   Review one answer together and try it again.") });
    }
    if (!practice.length && latest.some(t => Number(t.score) * 2 < Number(t.maximum)))
      blocks.push({ type: "paragraph", text: "Choose one question from the test to work through with your teacher." });
  } else blocks.push({ type: "heading", text: "Released tests" }, { type: "paragraph", text: "No results released this month." });

  const done = s.homework.filter(r => r.status === "done").length, missed = s.homework.filter(r => r.status === "overdue").length;
  if (done + missed) blocks.push({ type: "paragraph", text: "Homework   ·   " + done + " handed in    /    " + missed + " missed" +
    (missed ? "    ·    Ask which assignment to finish first." : "") });
  if (s.fees) {
    blocks.push({ type: "heading", text: "Fee account · current balance" }, { type: "stats", items: [
      { label: "Agreed fee", value: s.fees.total, unit: "rupees" },
      { label: "Paid", value: s.fees.paid, unit: "rupees" },
      { label: "Outstanding", value: s.fees.balance, unit: "rupees" },
    ] });
    if (s.fees.next_due) blocks.push({ type: "paragraph", text: "Next instalment due on " + formatDate(s.fees.next_due) });
  }
  blocks.push({ type: "heading", text: "Teacher’s comments" });
  return blocks;
}
