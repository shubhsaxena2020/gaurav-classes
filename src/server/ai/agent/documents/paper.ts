import { createHash } from "node:crypto";
import { AuthzError, UserError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { getTestForStaff, listTests } from "@/server/tests";
import { agrees, paired, selectBank, type Selection } from "./bank";
import type { ToolCtx } from "../tools";
import type { Paper, Questions } from "./spec";

export function matchesTest(t: { id: string; title: string; batchName: string }, name: string) {
  const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const parts = words(name), all = new Set(words(t.batchName + " " + t.title));
  return t.id === name || parts.length > 0 && parts.every(part => all.has(part));
}

function canShuffle(options: string[]) {
  // References, positional answers and ordered scales carry meaning in their original positions.
  if (options.some(o => /\b(?:all|none|both|neither|either|only)\b|\b[A-D1-9]\s*(?:and|or|&|,)\s*[A-D1-9]\b|\boption\s+[A-D]\b|उपर्युक्त|उपरोक्त|इनमें|सभी|कोई नहीं|केवल|दोनों/i.test(o))) return false;
  const numbers = options.map(o => Number(o.split("\n")[0].trim().replace(/[₹,%]/g, "")));
  return !numbers.every((v, i) => Number.isFinite(v) && (!i || v >= numbers[i - 1])) &&
    !numbers.every((v, i) => Number.isFinite(v) && (!i || v <= numbers[i - 1]));
}

async function snapshot(ctx: ToolCtx, block: Questions, state: Selection) {
  if (!can(ctx.scope.role, "tests.manage")) throw new AuthzError();
  if (block.bank && !block.test) return selectBank(ctx, block.bank, state);
  const name = block.test;
  if (!name || block.bank) throw new UserError("Choose either a saved test or a question bank request.");
  const available = await listTests(ctx.db, ctx.scope, ctx.now);
  const batch = block.batch?.trim().toLowerCase();
  const tests = available.filter(t => !batch || t.batchName.toLowerCase() === batch);
  const exact = tests.filter(t => t.id === name || t.title.toLowerCase() === name.toLowerCase());
  let matches = exact.length ? exact : tests.filter(t => matchesTest(t, name));
  // A model can split a combined title inside the test name. Require the complete recorded batch prefix.
  if (batch && !tests.length) matches = available.filter(t => {
    const prefix = t.batchName.toLowerCase() + " ";
    if (batch.startsWith(prefix)) return matchesTest(t, batch.slice(prefix.length) + " " + name);
    // Sometimes the batch field repeats part of the combined name across the boundary.
    const combined = name.toLowerCase();
    const start = (" " + combined + " ").indexOf(" " + batch + " ");
    return combined.startsWith(prefix) && start >= 0 && start < t.batchName.length &&
      start + batch.length > prefix.length && matchesTest(t, name.slice(prefix.length));
  });
  if (matches.length > 1) {
    // A preceding scoped lookup can have resolved a duplicate title to one ID.
    const last = ctx.results?.all().findLast(r => r.source.args.dataset === "tests");
    if (last?.rows.length === 1 && matches.some(t => t.id === last.rows[0].test_id))
      matches = matches.filter(t => t.id === last.rows[0].test_id);
  }
  if (matches.length !== 1) throw new UserError(matches.length ? "Several tests have that title. Use the test ID." : "Choose a saved test from your classes.");
  const { test, questions } = await getTestForStaff(ctx.db, ctx.scope, matches[0].id, ctx.now);
  if (!questions.length) throw new UserError("Add questions to this test first.");
  return { test, questions, repeated: 0, pattern: undefined };
}

// One snapshot for every set and its separate key, even if the bank changes mid-render.
export function paperReader(ctx: ToolCtx, state: Selection = {}) {
  let saved: Awaited<ReturnType<typeof snapshot>> | undefined;
  return async (block: Questions) => {
    saved ??= await snapshot(ctx, block, state);
    const paper = arrange(saved.test, saved.questions, block);
    if (paper.origin) Object.assign(paper.origin, { repeated: saved.repeated, pattern: saved.pattern });
    return paper;
  };
}
export const loadPaper = (ctx: ToolCtx, block: Questions) => paperReader(ctx)(block);

type Snapshot = Awaited<ReturnType<typeof getTestForStaff>>;
export type Item = Pick<Snapshot["questions"][number], "type" | "subjectName" | "marks" | "negative" | "options" | "answer" | "body" | "explanation"> & {
  section?: string; written?: boolean; questionId?: string | null; newInput?: Pick<import("@/server/tests").QuestionInput, "branchId" | "subjectId" | "chapter" | "difficulty">;
};
export function arrange(test: Pick<Snapshot["test"], "title" | "durationMin">,
  questions: Item[],
  block: Questions): Paper {
  const set = block.sets?.[0] ?? "A";
  const each = questions.length && questions.every(q => q.marks === questions[0].marks) ? questions[0].marks / 100 : undefined;
  const out: Paper["questions"] = [];
  const review: number[] = [];
  const penalties = new Map<number, number[]>();
  const sections = Map.groupBy(questions, q => [q.section ?? q.subjectName,
    { mcq_single: "Choose one", mcq_multi: "Choose all that apply", numeric: "Numerical answers" }[q.type]].filter(Boolean).join("  ·  "));
  for (const [label, group] of sections) {
    const marks = group.reduce((s, q) => s + q.marks, 0) / 100;
    const section = label + "    /    " + marks + (marks === 1 ? " mark" : " marks");
    // Permute within each section only. The paper and key share the same immutable test snapshot and ordering.
    const order = group.map((_, i) => i);
    if (set !== "A" && group.length > 1) {
      const seed = JSON.stringify([test.title, label, group.map(q => q.body)]);
      const ranked = order.map(i => ({ i, key: createHash("sha256").update(seed + set + i).digest("hex") }))
        .sort((a, b) => a.key.localeCompare(b.key)).map(x => x.i);
      // Distinct first questions guarantee distinct permutations even for a three-question section.
      const first = "ABCD".indexOf(set) % group.length;
      order.splice(0, order.length, first, ...ranked.filter(i => i !== first));
    }
    for (const index of order) {
      const q = group[index];
      const n = out.length + 1, options = q.type === "numeric" ? [] : q.options as string[];
      const permutation = options.map((_, i) => i);
      if (options.length > 1 && canShuffle(options) && (block.sets?.length || block.bank?.bilingual)) {
        // The same question has a different rotation in each set, independent of its position.
        const offset = (createHash("sha256").update(q.body).digest()[0] + "ABCD".indexOf(set)) % options.length;
        permutation.push(...permutation.splice(0, offset));
      }
      const bilingual = block.bank?.bilingual;
      const prompt = bilingual ? paired(q.body)! : [q.body];
      const column = (side: number) => ({
        stem: n + ".  " + prompt[side] + (each == null ? "   [" + q.marks / 100 + "]" : ""),
        options: permutation.map((original, i) => {
          const option = options[original];
          return String.fromCharCode(65 + i) + ". " + (bilingual ? paired(option)?.[side] ?? option : option);
        }),
      });
      const entry: Paper["questions"][number] = { section, ...column(0), hindi: bilingual ? column(1) : undefined };
      if (q.written || (!block.bank && !agrees(q))) {
        review.push(n);
      }
      if (block.key_only) {
        const answer = q.answer as { options: number[] } | { value: number };
        const correct = "options" in answer ? answer.options.map(i => permutation.indexOf(i)).sort((a, b) => a - b) : [];
        entry.answer = "options" in answer ? correct.map(i => String.fromCharCode(65 + i)).join(", ") : String(answer.value);
        entry.solution = n + ".  " + ("options" in answer ? correct.map(i => entry.options[i]).join(", ") : answer.value) +
          (q.written ? "  [New · Teacher review]" : "") + "\n" + (q.explanation || "No solution recorded.");
      }
      if (!penalties.has(q.negative)) penalties.set(q.negative, []);
      penalties.get(q.negative)!.push(n);
      out.push(entry);
    }
  }
  const penalty = penalties.size === 1 && penalties.has(0) ? "No negative marking." :
    "Deduction for a wrong answer: " + [...penalties].map(([p, nums]) => p / 100 + (p === 100 ? " mark" : " marks") +
      (penalties.size > 1 ? " on questions " + nums.join(", ") : "")).join(". ") + ".";
  return { type: "paper", title: test.title + " · Set " + set, each, minutes: test.durationMin, marks: questions.reduce((n, q) => n + q.marks, 0) / 100,
    warning: !block.bank && review.length ? "Check saved answers for questions " + review.join(", ") : undefined,
    origin: block.bank ? { bank: questions.length - review.length, written: review.length, review } : undefined,
    rough: block.rough_work ?? block.bank?.bilingual, sheetOnly: block.omr_only, sheet: !block.key_only && block.answer_sheet, keyOnly: block.key_only, solutions: block.solutions, penalty, questions: out };
}

export const fields = ["Name _____________________________________      Roll no. ____________________",
  "Batch _____________________________________      Date _______________________"];
export function longQuestion(q: Paper["questions"][number]) {
  const text = [q.stem, ...q.options].join("\n");
  return text.length > 480 || text.split("\n").length > 15;
}
export const signatures = "Student signature ______________________      Invigilator _____________________";
export const instructions = (p: Paper) => [
  [p.minutes + (p.minutes === 1 ? " minute" : " minutes"), p.marks + (p.marks === 1 ? " mark" : " marks"),
    p.questions.length + (p.questions.length === 1 ? " question" : " questions")].join("     /     "),
  fields[0], (p.each == null ? "Marks are shown in brackets." : "Each question " + p.each + (p.each === 1 ? " mark." : " marks.")) + " " + p.penalty,
];
export function optionLines(options: string[]) {
  const row = options.join("     ");
  if (row.length <= 40) return [row];
  if (options.length === 4 && options.every(o => o.length <= 17))
    return [options.slice(0, 2).join("     "), options.slice(2).join("     ")];
  return options;
}
export function sheetRows(p: Paper) {
  const answers = p.questions.map((q, i) => (i + 1) + ".  " + (q.options.length
    ? q.options.map((_, j) => String.fromCharCode(0x24b6 + j)).join("  ") : "____________"));
  const n = Math.ceil(answers.length / 4);
  return answers.slice(0, n).map((_, i) => Array.from({ length: 4 }, (_, j) => answers[i + n * j] ?? ""));
}

export function keyRows(p: Paper) {
  const cols = p.questions.length > 100 ? 6 : 5;
  const count = Math.ceil(p.questions.length / cols);
  return Array.from({ length: count }, (_, i) => Array.from({ length: cols }, (_, j) => {
    const n = j * count + i;
    return p.questions[n] ? (n + 1) + ".   " + p.questions[n].answer : "";
  }));
}
