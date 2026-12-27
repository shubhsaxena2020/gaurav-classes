import { createHash } from "node:crypto";
import { AuthzError, UserError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { aiQuestionMeta, batches, questions as bank, subjects } from "@/db/schema";
import { getTestForStaff, listTests, validateQuestion, type QuestionInput } from "@/server/tests";
import { resolveBatch } from "../resolve";
import { reviewDigest } from "@/server/review-digest";
import type { ToolCtx } from "../tools";
import type { Paper, Questions } from "./spec";

async function snapshot(ctx: ToolCtx, block: Questions) {
  if (!can(ctx.scope.role, "tests.manage")) throw new AuthzError();
  if (block.bank && !block.test) {
    const { batch, subject, chapter, count, minutes } = block.bank;
    const found = await resolveBatch(ctx.db, ctx.scope, batch);
    if ("clarify" in found) throw new UserError(found.question);
    if (!found.ok) throw new UserError(found.error);
    const candidates = await ctx.db.select({ q: bank, subjectName: subjects.name, meta: aiQuestionMeta }).from(bank)
      .innerJoin(subjects, eq(subjects.id, bank.subjectId))
      .innerJoin(batches, eq(batches.programmeId, subjects.programmeId))
      .leftJoin(aiQuestionMeta, eq(aiQuestionMeta.questionId, bank.id))
      .where(and(eq(batches.id, found.value.id), eq(bank.branchId, found.value.branchId), isNull(bank.deletedAt), isNull(subjects.deletedAt),
        sql`lower(${subjects.name}) = lower(${subject})`, chapter ? sql`lower(${bank.chapter}) = lower(${chapter})` : undefined))
      .orderBy(asc(bank.createdAt), asc(bank.id));
    const picked: Item[] = [];
    const seen = new Set<string>();
    const key = (body: string) => body.toLowerCase().trim().replace(/\s+/g, " ");
    for (const { q, subjectName, meta } of candidates) {
      if (seen.has(key(q.body)) || (meta?.flagged && meta.reviewedDigest !== reviewDigest(q))) continue;
      seen.add(key(q.body));
      picked.push({ ...q, subjectName, marks: 100, negative: 0 });
      if (picked.length === count) break;
    }
    const available = picked.length;
    for (const q of block.new_questions ?? []) {
      if (picked.length === count) break;
      if (seen.has(key(q.body))) continue;
      const item: Pick<QuestionInput, "type" | "body" | "options" | "answer"> = { body: q.body,
        type: q.options ? "mcq_single" : "numeric", options: q.options ?? [],
        answer: q.options ? { options: [q.answer] } : { value: q.answer, tolerance: 0 } };
      validateQuestion(item);
      seen.add(key(q.body));
      picked.push({ ...item, subjectName: subject, explanation: q.explanation, marks: 100, negative: 0, written: true });
    }
    if (picked.length < count) throw new UserError(available + " from the bank. Retry with " + (count - available) + " distinct new_questions for the shortage.");
    return { test: { title: [subject, chapter, found.value.name].filter(Boolean).join(" · "), durationMin: minutes ?? count }, questions: picked };
  }
  const name = block.test;
  if (!name || block.bank || block.new_questions?.length) throw new UserError("Choose either a saved test or a question bank request.");
  const matches = (await listTests(ctx.db, ctx.scope, ctx.now)).filter(t =>
    t.id === name || t.title.toLowerCase() === name.toLowerCase());
  if (matches.length !== 1) throw new UserError(matches.length ? "Several tests have that title. Use the test ID." : "Choose a saved test from your classes.");
  const { test, questions } = await getTestForStaff(ctx.db, ctx.scope, matches[0].id, ctx.now);
  if (!questions.length) throw new UserError("Add questions to this test first.");
  return { test, questions };
}

// One snapshot for every set and its separate key, even if the bank changes mid-render.
export function paperReader(ctx: ToolCtx) {
  let saved: Awaited<ReturnType<typeof snapshot>> | undefined;
  return async (block: Questions) => {
    saved ??= await snapshot(ctx, block);
    return arrange(saved.test, saved.questions, block);
  };
}
export const loadPaper = (ctx: ToolCtx, block: Questions) => paperReader(ctx)(block);

type Snapshot = Awaited<ReturnType<typeof getTestForStaff>>;
type Item = Pick<Snapshot["questions"][number], "type" | "subjectName" | "marks" | "negative" | "options" | "answer" | "body" | "explanation"> & { written?: boolean };
export function arrange(test: Pick<Snapshot["test"], "title" | "durationMin">,
  questions: Item[],
  block: Questions): Paper {
  const set = block.sets?.[0] ?? "A";
  const each = questions.length && questions.every(q => q.marks === questions[0].marks) ? questions[0].marks / 100 : undefined;
  const out: Paper["questions"] = [];
  const review: number[] = [];
  const penalties = new Map<number, number[]>();
  const sections = Map.groupBy(questions, q => [q.subjectName,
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
      const first = set === "B" ? 1 : 2 % group.length;
      order.splice(0, order.length, first, ...ranked.filter(i => i !== first));
    }
    for (const index of order) {
      const q = group[index];
      const n = out.length + 1, options = q.type === "numeric" ? [] : q.options as string[];
      const choice = (i: number) => String.fromCharCode(i + 65) + ". " + options[i];
      const entry: Paper["questions"][number] = { section, stem: n + ".  " + q.body + (each == null ? "   [" + q.marks / 100 + "]" : ""), options: options.map((_, i) => choice(i)) };
      if (q.written) {
        review.push(n);
      }
      if (block.key_only) {
        const answer = q.answer as { options: number[] } | { value: number };
        entry.solution = n + ".  " + ("options" in answer ? answer.options.map(choice).join(", ") : answer.value) +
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
    origin: block.bank ? { bank: questions.length - review.length, written: review.length, review } : undefined,
    sheet: !block.key_only && block.answer_sheet, keyOnly: block.key_only, penalty, questions: out };
}

export const fields = ["Name _____________________________________      Roll no. ____________________",
  "Batch _____________________________________      Date _______________________"];
export function longQuestion(q: Paper["questions"][number]) {
  const text = [q.stem, ...q.options].join("\n");
  return text.length > 480 || text.split("\n").length > 15;
}
export const signatures = "Student signature ______________________      Invigilator _____________________";
export const instructions = (p: Paper) => [
  p.minutes + " minutes     /     " + p.marks + " marks     /     " + p.questions.length + " questions",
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
