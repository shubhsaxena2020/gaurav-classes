/**
 * Paper blueprint: what the teacher asks for (sections, topic weightage, difficulty mix, marking), turned into generator parameters, plus a
 * compliance check of what was actually produced. Pure and model-free. English only.
 */
import { z } from "zod";
import { GenerateParams, MAX_QUESTIONS } from "@/server/ai/testgen/generate";

const pct = z.number().min(0).max(100);
const Topic = z.object({ topic: z.string().trim().min(1).max(80), weight: z.number().positive().max(100) }).strict();
const Section = z.object({
  name: z.string().trim().min(1).max(60),
  subject: z.string().trim().max(80).default(""),
  count: z.number().int().min(1).max(MAX_QUESTIONS),
  topics: z.array(Topic).max(12).default([]),
}).strict();

export const BlueprintBase = z.object({
  batchId: z.string().uuid(),
  title: z.string().trim().max(160).default(""),
  exam: z.string().trim().max(80).default(""),
  sections: z.array(Section).min(1).max(8),
  mix: z.object({ easy: pct, medium: pct, hard: pct }).strict().default({ easy: 30, medium: 40, hard: 30 }),
  marks: z.number().positive().max(100).default(1),
  negative: z.number().min(0).max(100).default(0),
  durationMin: z.number().int().min(1).max(300).optional(),
  instructions: z.string().trim().max(500).default(""),
}).strict();
export const Blueprint = BlueprintBase.superRefine((b, ctx) => {
  const total = b.sections.reduce((a, s) => a + s.count, 0);
  if (total > MAX_QUESTIONS) ctx.addIssue({ code: "custom", message: `At most ${MAX_QUESTIONS} questions in one paper.` });
  if (b.mix.easy + b.mix.medium + b.mix.hard <= 0) ctx.addIssue({ code: "custom", message: "The difficulty mix must add up to more than zero." });
  if (b.negative > b.marks) ctx.addIssue({ code: "custom", message: "Negative marks per wrong answer cannot exceed the marks per right answer." });
});
export type Blueprint = z.infer<typeof Blueprint>;
export type Difficulty = "easy" | "medium" | "hard";

/** Largest-remainder split of n by weights: whole numbers that add up to n exactly (ties go to the earlier entry). */
export function apportion(n: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const raw = weights.map((w) => (w / sum) * n);
  const base = raw.map(Math.floor);
  let left = n - base.reduce((a, b) => a + b, 0);
  [...raw.keys()].sort((a, b) => raw[b] - base[b] - (raw[a] - base[a]) || a - b).forEach((i) => {
    if (left > 0) {
      base[i]++;
      left--;
    }
  });
  return base;
}

export type SectionPlan = { name: string; subject: string; count: number; difficulty: Record<Difficulty, number>; topics: { topic: string; count: number }[] };
export type PaperPlan = { total: number; totalMarks: number; durationMin: number; sections: SectionPlan[]; warnings: string[] };

/** The exact counts the paper should have. Deterministic. */
export function planBlueprint(input: Blueprint): PaperPlan {
  const b = Blueprint.parse(input);
  const total = b.sections.reduce((a, s) => a + s.count, 0);
  const warnings: string[] = [];
  const sections = b.sections.map((s) => {
    const [easy, medium, hard] = apportion(s.count, [b.mix.easy, b.mix.medium, b.mix.hard]);
    const t = apportion(s.count, s.topics.map((x) => x.weight));
    const topics = s.topics.map((x, i) => ({ topic: x.topic, count: t[i] }));
    if (s.topics.length > s.count) warnings.push(`Section "${s.name}" lists more topics than questions; some topics get none.`);
    return { name: s.name, subject: s.subject, count: s.count, difficulty: { easy, medium, hard }, topics };
  });
  if (b.durationMin !== undefined && b.durationMin < total * 0.5) warnings.push("Less than 30 seconds per question.");
  return { total, totalMarks: Math.round(total * b.marks * 100) / 100, durationMin: b.durationMin ?? Math.max(10, Math.round(total * 1.2)), sections, warnings };
}

/** Topic weightage as plain teacher-style instructions for the generator (the generator has no topic field of its own). */
export function topicInstructions(b: Blueprint): string {
  const lines = b.sections.flatMap((s) => (s.topics.length ? [`Section "${s.name}" topic weightage: ${s.topics.map((t) => `${t.topic} ${t.weight}`).join(", ")}.`] : []));
  return [b.instructions, ...lines].filter(Boolean).join(" ").slice(0, 1500);
}

/** Generator parameters for a blueprint. Always `requireFull`: a weekly paper is saved whole or not at all. */
export function blueprintToParams(input: Blueprint, workId?: string): GenerateParams {
  const b = Blueprint.parse(input);
  const total = b.sections.reduce((a, s) => a + s.count, 0);
  return GenerateParams.parse({
    batchId: b.batchId,
    title: b.title,
    exam: b.exam,
    sections: b.sections.map((s) => ({ name: s.name, subject: s.subject, count: s.count })),
    count: total,
    mix: b.mix,
    marks: b.marks,
    negative: b.negative,
    durationMin: b.durationMin,
    instructions: topicInstructions(b),
    language: "en",
    useWeb: false,
    requireFull: true,
    workId,
  });
}

export type PaperItem = { section: string; topic: string; difficulty: Difficulty };
export type Compliance = { ok: boolean; issues: string[]; actual: { total: number; difficulty: Record<Difficulty, number> } };

/** Largest allowed gap per bucket: one question or this share of the section, whichever is larger. */
export const MIX_TOLERANCE = 0.15;

/** Does the produced paper match the blueprint? Section counts exactly; difficulty and topics within tolerance. */
export function checkCompliance(items: readonly PaperItem[], input: Blueprint, tol = MIX_TOLERANCE): Compliance {
  const plan = planBlueprint(input);
  const issues: string[] = [];
  const actual = { total: items.length, difficulty: { easy: 0, medium: 0, hard: 0 } as Record<Difficulty, number> };
  for (const it of items) actual.difficulty[it.difficulty]++;
  for (const s of plan.sections) {
    const mine = items.filter((i) => i.section === s.name);
    if (mine.length !== s.count) issues.push(`Section "${s.name}" has ${mine.length} questions, asked for ${s.count}.`);
    const allow = Math.max(1, Math.ceil(tol * s.count));
    for (const d of ["easy", "medium", "hard"] as const) {
      const got = mine.filter((i) => i.difficulty === d).length;
      if (Math.abs(got - s.difficulty[d]) > allow) issues.push(`Section "${s.name}" has ${got} ${d} questions, planned ${s.difficulty[d]}.`);
    }
    for (const t of s.topics) {
      const got = mine.filter((i) => i.topic.toLowerCase() === t.topic.toLowerCase()).length;
      if (Math.abs(got - t.count) > allow) issues.push(`Section "${s.name}" has ${got} on "${t.topic}", planned ${t.count}.`);
    }
  }
  const known = new Set(plan.sections.map((s) => s.name));
  if (items.some((i) => !known.has(i.section))) issues.push("Some questions belong to no planned section.");
  return { ok: issues.length === 0, issues, actual };
}
