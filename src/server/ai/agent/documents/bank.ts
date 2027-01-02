import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { agentWork, aiQuestionMeta, batches, questions, subjects, testQuestions, tests } from "@/db/schema";
import { UserError } from "@/lib/errors";
import { reviewDigest, type ReviewContent } from "@/server/review-digest";
import { matchRank, resolveBatch } from "../resolve";
import type { ToolCtx } from "../tools";
import type { GeneratedQuestion } from "../../testgen/checks";
import { cgl } from "./patterns";
import type { Questions } from "./spec";
import type { Item } from "./paper";

export type Edition = { batchId: string; seed: string; repeated: number;
  sections: { ids: string[]; digests: string[]; fresh: GeneratedQuestion[] }[] };
export type Selection = { edition?: Edition };
const normal = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const aliases = [["maths", "math", "mathematics", "quantitative aptitude", "quant"], ["general awareness", "gk", "general knowledge", "ga"],
  ["general intelligence and reasoning", "reasoning"], ["english", "english comprehension"]];
const canonical = (s: string) => aliases.find(a => a.includes(normal(s)))?.[0] ?? normal(s);

// Paired bank entries store the English line first, followed by the Hindi line.
export function paired(text: string) {
  const split = /\n(?=[^\n]*[\u0900-\u097f])/.exec(text);
  if (split && /[A-Za-z]/.test(text.slice(0, split.index)))
    return [text.slice(0, split.index).trim(), text.slice(split.index).trim()];
}

export function agrees(q: ReviewContent) {
  const final = /(?:\banswer(?: is)?|\bresult is|\btherefore|(?:^|[.,\n]\s*|\bso\s+)[a-z]\s*=)\s*:?\s*(-?\d+(?:\.\d+)?)\s*[.!]?$/i.exec(q.explanation);
  if (!final) return true;
  const answer = q.answer as { options?: number[]; value?: number; tolerance?: number };
  const value = answer.value ?? (answer.options?.length === 1 ? Number((q.options as string[])[answer.options[0]]) : NaN);
  return !Number.isFinite(value) || Math.abs(value - Number(final[1])) <= (answer.tolerance ?? 0);
}

export async function selectBank(ctx: ToolCtx, input: NonNullable<Questions["bank"]>, state: Selection) {
  let found = await resolveBatch(ctx.db, ctx.scope, input.batch);
  // A model can repeat the separate subject field at the end of the batch field.
  // Only accept an exact, unique scoped batch after removing that duplication.
  if ("ok" in found && !found.ok && input.subject) {
    const suffix = " " + normal(input.subject);
    const combined = normal(input.batch);
    if (combined.endsWith(suffix)) {
      const name = combined.slice(0, -suffix.length);
      const match = await resolveBatch(ctx.db, ctx.scope, name);
      if ("ok" in match && match.ok && normal(match.value.name) === name) found = match;
    }
  }
  if ("clarify" in found) throw new UserError(found.question);
  if (!found.ok) throw new UserError(found.error);
  const batch = found.value;
  const pattern = input.pattern ? cgl : undefined;
  const sections = input.sections ?? (input.subject && input.count ? [{ ...input, subject: input.subject, count: input.count }] :
    pattern?.subjects.map(subject => ({ subject, count: input.count ?? pattern.count, chapter: input.chapter, marks: input.marks, negative: input.negative })));
  if (!sections?.length) throw new UserError("Choose a subject and count, sections, or an exam pattern.");
  const total = sections.reduce((s, x) => s + x.count, 0);
  if (total > 100) throw new UserError("Use at most 100 questions across all sections.");
  const available = await ctx.db.select({ id: subjects.id, name: subjects.name }).from(subjects)
    .innerJoin(batches, eq(batches.programmeId, subjects.programmeId)).where(and(eq(batches.id, batch.id), isNull(subjects.deletedAt)));
  const plan = sections.map(s => {
    const name = canonical(s.subject);
    const exact = available.filter(a => canonical(a.name) === name);
    const matches = exact.length ? exact : available.filter(a => matchRank(name, a.name) > 0);
    if (matches.length !== 1) throw new UserError("Choose a batch subject for " + s.subject + ". Available subjects are " + available.map(a => a.name).join(", ") + ".");
    const marks = Math.round(100 * (s.marks ?? input.marks ?? pattern?.marks ?? 1));
    const negative = Math.round(100 * (s.negative ?? input.negative ?? pattern?.negative ?? 0));
    if (marks < 1 || negative > marks) throw new UserError("Check the section marks and deduction.");
    return { ...s, difficulty: ("difficulty" in s ? s.difficulty : undefined) ?? input.difficulty, subject: matches[0].name, subjectId: matches[0].id, marks, negative };
  });
  const candidates = await ctx.db.select({ q: questions, meta: aiQuestionMeta }).from(questions)
    .leftJoin(aiQuestionMeta, eq(aiQuestionMeta.questionId, questions.id)).where(and(eq(questions.branchId, batch.branchId),
      inArray(questions.subjectId, plan.map(s => s.subjectId)), isNull(questions.deletedAt)));
  // Match snapshots too. An imported copy can have the same stem under a different bank ID.
  const protectedRows = await ctx.db.select({ id: testQuestions.questionId, body: testQuestions.body }).from(testQuestions)
    .innerJoin(tests, eq(tests.id, testQuestions.testId)).where(and(eq(tests.branchId, batch.branchId), isNull(tests.deletedAt),
      or(gt(tests.endsAt, ctx.now), and(eq(tests.batchId, batch.id), isNull(tests.resultsPublishedAt)))));
  const locked = new Set(protectedRows.map(r => r.id));
  const stems = new Set(protectedRows.map(r => normal(r.body)));
  const pool = candidates.filter(({ q, meta }) => !locked.has(q.id) && !stems.has(normal(q.body))
    && (!input.bilingual || paired(q.body) && (q.options as string[]).every(o => !/[A-Za-z\u0900-\u097f]/.test(o) || paired(o)))
    && (!meta?.flagged || meta.reviewedDigest === reviewDigest(q)) && agrees(q)
    && (!pattern || q.type === "mcq_single")).map(x => x.q);
  const saved = state.edition;
  const edition: Edition = saved ?? { batchId: batch.id, seed: randomUUID(), repeated: 0, sections: [] };
  if (edition.batchId !== batch.id) throw new UserError("The batch has changed. Choose it again.");
  const recent = new Set<string>();
  if (!saved) {
    const past = ctx.db.select({ id: tests.id }).from(tests).where(and(eq(tests.batchId, batch.id), ne(tests.status, "draft")))
      .orderBy(desc(tests.startsAt)).limit(3);
    for (const r of await ctx.db.select({ id: testQuestions.questionId }).from(testQuestions).where(inArray(testQuestions.testId, past)))
      if (r.id) recent.add(r.id);
    const files = await ctx.db.select({ sections: sql<Edition["sections"]>`data->'recipe'->'edition'->'sections'` }).from(agentWork)
      .where(and(eq(agentWork.kind, "assistant_file"), sql`data->'recipe'->'edition'->>'batchId' = ${batch.id}`))
      .orderBy(desc(agentWork.createdAt)).limit(6);
    for (const f of files) for (const section of f.sections) for (const id of section.ids) recent.add(id);
  }
  const seen = new Set<string>();
  const groups = plan.map((s, i) => {
    const choices = pool.filter(q => q.subjectId === s.subjectId && (!s.difficulty || q.difficulty === s.difficulty) && (!s.chapter || normal(q.chapter) === normal(s.chapter)));
    if (saved) return saved.sections[i].ids.map((id, j) => {
      const q = choices.find(q => q.id === id);
      if (!q || reviewDigest(q) !== saved.sections[i].digests[j]) throw new UserError("A selected question changed. Make a fresh paper.");
      return q;
    });
    const counts = new Map<string, number>();
    const ranked = choices.map(q => ({ q, random: createHash("sha256").update(edition.seed + q.id).digest("hex") }));
    const score = (q: typeof pool[number]) => (recent.has(q.id) ? 10000 : 0) + (counts.get(q.chapter) ?? 0) + (counts.get(q.difficulty) ?? 0);
    const picks: typeof pool = [];
    for (let j = 0; j < s.count; j++) {
      const next = ranked.filter(a => !seen.has(normal(a.q.body))).sort((a, b) => score(a.q) - score(b.q) || a.random.localeCompare(b.random))[0]?.q;
      if (!next) break;
      seen.add(normal(next.body));
      for (const k of [next.chapter, next.difficulty]) counts.set(k, (counts.get(k) ?? 0) + 1);
      if (recent.has(next.id)) edition.repeated++;
      picks.push(next);
    }
    edition.sections.push({ ids: picks.map(q => q.id), digests: picks.map(reviewDigest), fresh: [] });
    return picks;
  });
  const title = [input.pattern ?? [...new Set(plan.map(s => s.subject))].join(" / "), batch.name].join(" · ");
  const missing = plan.map((s, i) => ({ subject: s.subject, chapter: s.chapter, difficulty: s.difficulty, count: s.count - groups[i].length, avoid: groups.flat().map(q => q.body) }));
  if (!saved && missing.some(s => s.count)) {
    if (input.bilingual) {
      const short = missing.reduce((sum, s) => sum + s.count, 0);
      throw new UserError("The bank has " + (total - short) + " eligible Hindi and English questions for this paper. " + short + " more needed.");
    }
    const { writeShortages } = await import("./shortage");
    const fresh = await writeShortages(ctx, batch.branchId, input.pattern ?? batch.programmeName, missing);
    fresh.forEach((items, i) => { edition.sections[i].fresh = items; });
  }
  const items: Item[] = [];
  const delivered = new Set<string>();
  plan.forEach(({ subject, marks, negative, count }, i) => {
    const grading = { subjectName: subject, marks, negative,
      section: input.sections ? "Section " + (i + 1) + " · " + (plan[i].chapter || subject) : undefined };
    for (const q of groups[i]) items.push({ ...q, ...grading, questionId: q.id });
    const fresh = edition.sections[i].fresh;
    if (fresh.length + groups[i].length !== count) throw new UserError("The paper is incomplete. Ask for a fresh paper.");
    for (const q of fresh) {
      const item = { ...q, ...grading, written: true, newInput: { subjectId: plan[i].subjectId, branchId: batch.branchId,
        chapter: plan[i].chapter || q.topic || subject, difficulty: q.difficulty },
        answer: q.type === "numeric" ? { value: q.numericAnswer!, tolerance: q.tolerance ?? 0 } : { options: [q.answer!] } };
      if (stems.has(normal(item.body))) throw new UserError("A question is reserved for a test. Make a fresh paper.");
      if (!agrees(item)) throw new UserError("A solution contradicts its answer. Make a fresh paper.");
      items.push(item);
    }
  });
  for (const item of items) {
    const stem = normal(item.body);
    if (delivered.has(stem)) throw new UserError("Two questions have the same stem. Make a fresh paper.");
    delivered.add(stem);
  }
  state.edition = edition;
  return { test: { title, durationMin: input.minutes ?? pattern?.minutes ?? total }, questions: items, repeated: edition.repeated, pattern: pattern?.source };
}
