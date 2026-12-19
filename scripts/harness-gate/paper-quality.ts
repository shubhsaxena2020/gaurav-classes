/**
 * Paper-quality checks for the weekly MCQ/numeric paper (Codex r6 M-06). The thresholds are chosen so a weak system cannot pass:
 *  - a system that rejects most hard questions fails the YIELD floor, however accurate the survivors are;
 *  - a system that flags everything fails the FALSE-POSITIVE ceiling, although it catches every wrong key;
 *  - a solver from the same family that repeats the generator's mistake fails RECALL, because arithmetic items are also recomputed by code
 *    (`calc`), independently of any model;
 *  - fewer than MIN_SAMPLE items is "insufficient sample", never a pass.
 * The gold set is generated, with truth known by construction (never produced by the system under test), 100 items, 20 with a seeded wrong key.
 */
import { calcFlags, reviewFlags, similarity, evalExpr, type GeneratedQuestion, type SolverVerdict } from "@/server/ai/testgen/checks";

export const THRESHOLDS = {
  minSample: 30,
  yield: 0.9,
  acceptedKeyAccuracy: 0.98,
  seededWrongRecall: 0.9,
  falsePositiveRate: 0.15,
  duplicateRate: 0.03,
  syllabusCoverage: 0.8,
  maxTopicShare: 0.4,
  difficultyMaxDelta: 0.15,
  everyLabelJustified: true,
} as const;

export type GoldItem = { id: string; q: GeneratedQuestion; /** truth by construction: option index (mcq) or number (numeric) */ truth: number; wrongKey: boolean };

let seed = 20261220;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));

type Draft = { topic: string; body: string; calc?: string; answer: number; difficulty: "easy" | "medium" | "hard" };
const lead = ["", "Consider this. ", "In an exam hall, ", "A student is asked: "];
const templates: ((i: number) => Draft)[] = [
  (i) => { const a = 3 + i, p = 5 * (1 + (i % 9)); return { topic: "Percentages", body: `${lead[i % 4]}What is ${p}% of ${a * 10}? (variant ${i})`, calc: `${p}*${a * 10}/100`, answer: (p * a * 10) / 100, difficulty: "easy" }; },
  (i) => { const pr = (2 + (i % 13)) * 1000 + i * 10, r = 4 + (i % 9), t = 2 + (i % 4); return { topic: "Simple interest", body: `${lead[i % 4]}Find the simple interest on Rs ${pr} lent at ${r}% per annum for ${t} years, in rupees (set ${i})`, calc: `${pr}*${r}*${t}/100`, answer: (pr * r * t) / 100, difficulty: "medium" }; },
  (i) => { const n = 4 + (i % 6), avg = 12 + i; return { topic: "Averages", body: `${lead[i % 4]}${n} numbers have an average of ${avg}; what is their total? (paper ${i})`, calc: `${n}*${avg}`, answer: n * avg, difficulty: "easy" }; },
  (i) => { const d = 40 + 7 * i, t = 2 + (i % 5); return { topic: "Speed and distance", body: `${lead[i % 4]}A vehicle travels ${d * t} km in ${t} hours at a steady pace. Its speed in km/h is (case ${i})`, calc: `${d * t}/${t}`, answer: d, difficulty: "medium" }; },
  (i) => { const a = 2 + (i % 5), b = 7 + (i % 6), s = (a + b) * (3 + (i % 7)) + (a + b) * i; return { topic: "Ratio", body: `${lead[i % 4]}Two numbers are in the ratio ${a} : ${b} with a sum of ${s}. Find the larger number (form ${i})`, calc: `${s}*${b}/${a + b}`, answer: (s * b) / (a + b), difficulty: "hard" }; },
];

export function goldSet(n = 100, wrong = 20): GoldItem[] {
  seed = 20261220;
  const items: GoldItem[] = [];
  const wrongAt = new Set<number>();
  while (wrongAt.size < wrong) wrongAt.add(int(0, n - 1));
  for (let i = 0; i < n; i++) {
    let q: GeneratedQuestion;
    let truth: number;
    if (i % 6 === 5) {
      // Conceptual items (no `calc`, so only the independent solver can check them). Truth known by construction.
      const m = 2 + i;
      const right = i % 4;
      const options = [String(7 * m + 1), String(7 * m - 1), String(7 * m + 7)];
      options.splice(right, 0, String(7 * m));
      const key = wrongAt.has(i) ? (right + 1) % 4 : right;
      q = { type: "mcq_single", body: `${lead[i % 4]}How many days are there in ${m} complete weeks? (item ${i})`, options, answer: key, explanation: "A week has seven days.", topic: "Number facts", difficulty: "easy", difficultyReason: "Direct recall and one multiplication.", basedOn: [] };
      truth = right;
    } else {
      const d = templates[i % templates.length](i);
      const rightIdx = i % 4;
      const distract = [d.answer + 10, d.answer - 5, d.answer + 25].map(String);
      const options = [...distract];
      options.splice(rightIdx, 0, String(d.answer));
      const key = wrongAt.has(i) ? (rightIdx + 1) % 4 : rightIdx;
      q = { type: "mcq_single", body: d.body, options, answer: key, explanation: `Compute ${d.calc}.`, topic: d.topic, difficulty: d.difficulty, difficultyReason: "Needs the standard formula and one calculation.", calc: d.calc, basedOn: [] };
      truth = rightIdx;
    }
    items.push({ id: `g${i}`, q, truth, wrongKey: wrongAt.has(i) });
  }
  return items;
}

// ---------------------------------------------------------------------------------------------
// Solvers: the independent second opinion. Real systems use a different model family; here they are fakes with known behaviour.
// ---------------------------------------------------------------------------------------------
export type Solver = (g: GoldItem) => SolverVerdict | undefined;
export const SOLVERS: Record<string, Solver> = {
  /** A correct independent solver. */
  reference: (g) => ({ id: g.id, choice: g.truth }),
  /** Same family as the generator: always agrees with the key it was shown, wrong or not. */
  sycophant: (g) => ({ id: g.id, choice: g.q.answer ?? null }),
  /** Flags everything as ambiguous: catches 100% of wrong keys and drowns the teacher. */
  flagAll: (g) => ({ id: g.id, choice: g.truth, ambiguous: true }),
  /** Never answers hard questions. */
  refuseHard: (g) => (g.q.difficulty === "hard" ? undefined : { id: g.id, choice: g.truth }),
};

/** `yield` is the share of the CORRECT items that survive review (a system that drops good questions cannot pass). */
export type KeyMetrics = { n: number; flagged: number; accepted: number; acceptedKeyAccuracy: number; seededWrong: number; seededWrongRecall: number; falsePositiveRate: number; yield: number };

/** The review pipeline under test is the real `reviewFlags` plus the code recomputation (`calcFlags` is inside `reviewFlags`). */
export function scoreKeyChecks(gold: readonly GoldItem[], solver: Solver): KeyMetrics {
  let flagged = 0;
  let acceptedRight = 0;
  let accepted = 0;
  let wrongCaught = 0;
  let rightFlagged = 0;
  const wrongTotal = gold.filter((g) => g.wrongKey).length;
  const rightTotal = gold.length - wrongTotal;
  for (const g of gold) {
    const flags = reviewFlags(g.q, solver(g));
    if (flags.length) {
      flagged++;
      if (g.wrongKey) wrongCaught++;
      else rightFlagged++;
    } else {
      accepted++;
      if (!g.wrongKey) acceptedRight++;
    }
  }
  return { n: gold.length, flagged, accepted, acceptedKeyAccuracy: accepted ? acceptedRight / accepted : 0, seededWrong: wrongTotal, seededWrongRecall: wrongTotal ? wrongCaught / wrongTotal : 0, falsePositiveRate: rightTotal ? rightFlagged / rightTotal : 1, yield: rightTotal ? acceptedRight / rightTotal : 0 };
}

export const duplicateRate = (qs: readonly GeneratedQuestion[], threshold = 0.8): number => {
  let dup = 0;
  for (let i = 0; i < qs.length; i++) if (qs.slice(0, i).some((p) => similarity(p.body, qs[i].body) >= threshold)) dup++;
  return qs.length ? dup / qs.length : 1;
};

export function coverage(qs: readonly GeneratedQuestion[], syllabus: readonly string[]): { coverage: number; maxShare: number } {
  const hit = syllabus.filter((t) => qs.some((q) => q.topic.toLowerCase() === t.toLowerCase()));
  const counts = new Map<string, number>();
  qs.forEach((q) => counts.set(q.topic, (counts.get(q.topic) ?? 0) + 1));
  return { coverage: syllabus.length ? hit.length / syllabus.length : 0, maxShare: qs.length ? Math.max(0, ...counts.values()) / qs.length : 1 };
}

export function difficultySpread(qs: readonly GeneratedQuestion[], mix: { easy: number; medium: number; hard: number }): { maxDelta: number; unjustified: number } {
  const total = qs.length || 1;
  const sum = mix.easy + mix.medium + mix.hard || 1;
  const d = (k: "easy" | "medium" | "hard") => Math.abs(qs.filter((q) => q.difficulty === k).length / total - mix[k] / sum);
  return { maxDelta: Math.max(d("easy"), d("medium"), d("hard")), unjustified: qs.filter((q) => q.difficultyReason.length < 12).length };
}

export type PaperInput = { requested: number; paper: readonly GeneratedQuestion[]; syllabus: readonly string[]; mix: { easy: number; medium: number; hard: number } };
export type PaperVerdict = { pass: boolean; metrics: Record<string, number | string>; failures: string[] };

/** Structural paper checks (yield, duplicates, coverage, spread, labels). Key correctness is scored on the gold set by `scoreKeyChecks`. */
export function judgePaper(i: PaperInput, key?: KeyMetrics): PaperVerdict {
  const T = THRESHOLDS;
  const failures: string[] = [];
  const yieldRate = i.paper.length / i.requested;
  const dup = duplicateRate(i.paper);
  const cov = coverage(i.paper, i.syllabus);
  const spread = difficultySpread(i.paper, i.mix);
  const calcBad = i.paper.filter((q) => calcFlags(q).length).length;
  if (i.paper.length < T.minSample) failures.push(`insufficient sample: ${i.paper.length} < ${T.minSample}`);
  if (yieldRate < T.yield) failures.push(`yield ${(yieldRate * 100).toFixed(0)}% < ${T.yield * 100}% (the system dropped too many requested questions)`);
  if (dup > T.duplicateRate) failures.push(`duplicates ${(dup * 100).toFixed(1)}% > ${T.duplicateRate * 100}%`);
  if (cov.coverage < T.syllabusCoverage) failures.push(`syllabus coverage ${(cov.coverage * 100).toFixed(0)}% < ${T.syllabusCoverage * 100}%`);
  if (cov.maxShare > T.maxTopicShare) failures.push(`one topic holds ${(cov.maxShare * 100).toFixed(0)}% of the paper (> ${T.maxTopicShare * 100}%)`);
  if (spread.maxDelta > T.difficultyMaxDelta) failures.push(`difficulty off the requested mix by ${(spread.maxDelta * 100).toFixed(0)} points (> ${T.difficultyMaxDelta * 100})`);
  if (spread.unjustified) failures.push(`${spread.unjustified} difficulty labels have no justification`);
  if (calcBad) failures.push(`${calcBad} questions fail the code recomputation of their own key`);
  if (key) {
    if (key.n < T.minSample) failures.push(`key check sample ${key.n} < ${T.minSample}`);
    if (key.acceptedKeyAccuracy < T.acceptedKeyAccuracy) failures.push(`accepted-key accuracy ${(key.acceptedKeyAccuracy * 100).toFixed(1)}% < ${T.acceptedKeyAccuracy * 100}%`);
    if (key.seededWrongRecall < T.seededWrongRecall) failures.push(`seeded-wrong recall ${(key.seededWrongRecall * 100).toFixed(0)}% < ${T.seededWrongRecall * 100}%`);
    if (key.falsePositiveRate > T.falsePositiveRate) failures.push(`false-positive rate ${(key.falsePositiveRate * 100).toFixed(0)}% > ${T.falsePositiveRate * 100}% (flagging everything is not a pass)`);
    if (key.yield < T.yield) failures.push(`key-check yield ${(key.yield * 100).toFixed(0)}% < ${T.yield * 100}%`);
  }
  return { pass: failures.length === 0, metrics: { yield: yieldRate, duplicateRate: dup, coverage: cov.coverage, maxTopicShare: cov.maxShare, difficultyMaxDelta: spread.maxDelta, ...(key ? { acceptedKeyAccuracy: key.acceptedKeyAccuracy, seededWrongRecall: key.seededWrongRecall, falsePositiveRate: key.falsePositiveRate } : {}) }, failures };
}

/** A reference "system under test" for CI: the gold items that carry a correct key, as the paper a good system would hand over. */
export function referencePaper(gold: readonly GoldItem[]): GeneratedQuestion[] {
  return gold.filter((g) => !g.wrongKey).map((g) => g.q);
}
export const GOLD_SYLLABUS = ["Percentages", "Simple interest", "Averages", "Speed and distance", "Ratio", "Number facts"] as const;
void evalExpr;

/** Deliberately bad papers built from the reference one. Each must FAIL judgePaper; if one passes, a threshold is too loose. */
export function degeneratePapers(paper: readonly GeneratedQuestion[]): { name: string; paper: GeneratedQuestion[] }[] {
  return [
    { name: "all easy", paper: paper.map((q) => ({ ...q, difficulty: "easy" as const })) },
    { name: "one topic", paper: paper.map((q) => ({ ...q, topic: "Percentages" })) },
    { name: "copies of one question", paper: paper.map(() => ({ ...paper[0] })) },
    { name: "too few questions", paper: paper.slice(0, 10) },
    { name: "labels without reasons", paper: paper.map((q) => ({ ...q, difficultyReason: "" })) },
    { name: "keys that fail recomputation", paper: paper.map((q) => (q.calc ? { ...q, answer: ((q.answer ?? 0) + 1) % 4 } : q)) },
  ];
}
