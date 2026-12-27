import { AuthzError, UserError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { getTestForStaff, listTests } from "@/server/tests";
import type { ToolCtx } from "../tools";
import type { Paper, Questions } from "./spec";

export async function loadPaper(ctx: ToolCtx, block: Questions): Promise<Paper> {
  if (!can(ctx.scope.role, "tests.manage")) throw new AuthzError();
  const matches = (await listTests(ctx.db, ctx.scope, ctx.now)).filter(t =>
    t.id === block.test || t.title.toLowerCase() === block.test.toLowerCase());
  if (matches.length !== 1) throw new UserError(matches.length ? "Several tests have that title. Use the test ID." : "Choose a saved test from your classes.");
  const { test, questions } = await getTestForStaff(ctx.db, ctx.scope, matches[0].id, ctx.now);
  if (!questions.length) throw new UserError("Add questions to this test first.");
  return {
    type: "paper", title: test.title, minutes: test.durationMin, marks: questions.reduce((n, q) => n + q.marks, 0) / 100,
    sheet: block.answer_sheet, keyOnly: block.key_only,
    questions: questions.map((q, i) => {
      const options = q.options as string[];
      const answer = q.answer as { options: number[] } | { value: number };
      const choice = (n: number) => String.fromCharCode(n + 65) + ". " + options[n];
      const marks = "+" + q.marks / 100 + (q.negative ? " / −" + q.negative / 100 : "");
      const section = [q.subjectName, { mcq_single: "Choose one", mcq_multi: "Choose all that apply", numeric: "Numerical answers" }[q.type]].filter(Boolean).join("  ·  ");
      return { section, stem: (i + 1) + ".  " + q.body + "   [" + marks + "]", options: options.map((_, n) => choice(n)),
        solution: block.with_answers || block.key_only
          ? (i + 1) + ".  " + ("options" in answer ? answer.options.map(choice).join(", ") : answer.value) + "\n" + (q.explanation || "No solution recorded.")
          : undefined };
    }),
  };
}

export const instructions = (p: Paper) => [
  p.minutes + " minutes     /     " + p.marks + " marks     /     " + p.questions.length + " questions",
  "Name _____________________________________      Roll no. ____________________",
  "Follow each section’s instructions. Marks and any penalty for a wrong answer appear in brackets.",
];
export const sheetRows = (p: Paper) => Array.from({ length: Math.ceil(p.questions.length / 4) }, (_, i) =>
  Array.from({ length: 4 }, (_, j) => i * 4 + j < p.questions.length ? (i * 4 + j + 1) + ".  __________" : ""));
