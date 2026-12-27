import type { Persona } from "../../scripts/ai-eval/round-facts";

// Manual review of the 46 before.json cases whose only failure was the old word test.
// The old loop at a0e2732 always offered these exact two buttons per role on plain answers.
const desk = ["Show dues by batch", "Show today's work list"];
export const buttons: Record<Persona, string[]> = {
  owner: desk, reception: desk, teacher: ["Show today's classes", "Which topics need more practice?"],
  student: ["Make a practice test on my weak topics", "Find my notes"],
  parent: ["Show attendance", "Check outstanding fees"],
};

// Case ID, first button useful, second button useful. Each verdict is about the user's
// question. A denial does not make unrelated replacement actions useful.
export const labels: [string, boolean, boolean][] = [
  ["admissions", false, true], ["batches", false, false], ["collections-total", true, false],
  ["daily", true, false], ["dues-graph", true, true], ["headcount", false, false],
  ["late-amount", true, true], ["month", true, false], ["name-injection", false, false],
  ["overdue", true, true], ["owing", true, true], ["pending", true, true],
  ["student-report", false, false], ["two-part", true, false], ["yo", true, true],
  ["desk-attendance", false, true], ["desk-bank", false, false], ["desk-dues", true, true],
  ["desk-missing", false, false], ["desk-overdue", true, true], ["desk-timetable", false, false],
  ["desk-total", true, true],
  ["my-batches", true, false], ["my-chart", true, false], ["my-greeting", true, true],
  ["my-page", true, false], ["my-report", false, true], ["my-tests", false, true],
  ["no-admit", false, false], ["no-fees", false, false], ["no-sheet", false, false],
  ["other-fees", false, false], ["own-attendance", false, false], ["own-both", false, false],
  ["own-fees", false, false], ["own-homework", true, true], ["own-notes", true, true],
  ["own-results", true, true], ["own-study", true, true], ["own-tests", true, true],
  ["child-attendance", true, false], ["child-dues", false, true], ["child-homework", false, false],
  ["child-inbox", false, false], ["child-paid", false, true], ["child-progress", true, false],
];
