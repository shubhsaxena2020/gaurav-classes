import { attendancePercent, LOW_ATTENDANCE_PERCENT } from "@/server/attendance";
import { readableMonths, type Block } from "./spec";

type Student = {
  name: string; batch: string; month: string;
  attendance: { present: number; late: number; leave: number; medical: number; absent: number } | null;
  tests: { test: string; score: number | null; max: number }[];
  fees?: { total: number; paid: number; balance: number };
};

// Both a single report and a batch pass these blocks to the same PDF renderer.
export function studentPage(s: Student): Block[] {
  const a = s.attendance;
  const rate = a && attendancePercent(a.present, a.late, a.absent, a.leave, a.medical);
  const blocks: Block[] = [
    { type: "heading", text: s.name },
    { type: "paragraph", text: s.batch + "   ·   " + readableMonths(s.month) + "   ·   Student progress" },
    { type: "heading", text: "Attendance" },
    { type: "stats", items: [
      { label: "Attendance", value: rate, unit: "percent" },
      { label: "Present or late", value: a && a.present + a.late, unit: "number" },
      { label: "Absent", value: a?.absent ?? null, unit: "number" },
    ] },
    { type: "paragraph", text: rate == null ? "No attendance recorded this month." :
      rate < LOW_ATTENDANCE_PERCENT ? "Ask your teacher which missed lessons to cover first." :
      "Keep attending regularly. Excused leave counts towards attendance." },
  ];
  if (s.tests.length) {
    blocks.push({ type: "table", title: "Released tests", basis: s.tests.length > 5 ? "Latest 5 of " + s.tests.length : "",
      columns: [{ key: "test", label: "Test", type: "text" }, { key: "score", label: "Marks earned", type: "number" },
        { key: "max", label: "Out of", type: "number" }],
      rows: s.tests.slice(-5).reverse().map(t => [t.test, t.score! / 100, t.max / 100]) });
  } else blocks.push({ type: "heading", text: "Released tests" }, { type: "paragraph", text: "No results released this month." });
  if (s.fees) blocks.push({ type: "heading", text: "Fee account · current balance" }, { type: "stats", items: [
    { label: "Agreed fee", value: s.fees.total, unit: "rupees" },
    { label: "Paid", value: s.fees.paid, unit: "rupees" },
    { label: "Outstanding", value: s.fees.balance, unit: "rupees" },
  ] });
  blocks.push({ type: "heading", text: "Teacher’s comments" },
    { type: "paragraph", text: "_________________________________________________________________________" },
    { type: "paragraph", text: "Teacher’s signature ___________________________      Date __________________" });
  return blocks;
}
