/** WP-07 paper studio, pure parts: blueprint, key separation, recomputation, ensemble, gold set. No database. */
import { describe, it, expect } from "vitest";
import { Blueprint, apportion, blueprintToParams, checkCompliance, planBlueprint, type PaperItem } from "@/server/harness/studio/blueprint";
import { KeyLeak, assertPublicModelInput, toPublicQuestion } from "@/server/harness/studio/key-guard";
import { ensembleFlags, recomputeKey } from "@/server/harness/studio/verify";
import { buildSolvePrompt } from "@/server/ai/testgen/generate";
import { goldSet } from "../../../scripts/harness-gate/paper-quality";
import { BLUEPRINT_CASES, loadGold } from "../../../scripts/ai-eval/harness/07.cases";
import type { GeneratedQuestion } from "@/server/ai/testgen/checks";

const q = (over: Partial<GeneratedQuestion> = {}): GeneratedQuestion => ({ type: "mcq_single", body: "What is 12% of 250?", options: ["25", "30", "35", "40"], answer: 1, explanation: "12 times 250 divided by 100 is 30.", topic: "Percentages", difficulty: "easy", difficultyReason: "One direct calculation.", calc: "12*250/100", basedOn: [], ...over });

describe("blueprint", () => {
  it("apportion adds up to n exactly", () => {
    for (const n of [1, 7, 10, 20, 33, 60]) for (const w of [[1, 1, 1], [30, 40, 30], [0, 0, 5], [70, 30, 0]]) expect(apportion(n, w).reduce((a, b) => a + b, 0)).toBe(n);
  });

  it.each(BLUEPRINT_CASES)("case $id compiles to the planned counts", (c) => {
    const bp = Blueprint.parse(c.blueprint);
    const plan = planBlueprint(bp);
    expect(plan.total).toBe(c.total);
    if (c.difficulty) expect(plan.sections.reduce((a, s) => ({ easy: a.easy + s.difficulty.easy, medium: a.medium + s.difficulty.medium, hard: a.hard + s.difficulty.hard }), { easy: 0, medium: 0, hard: 0 })).toEqual(c.difficulty);
    for (const s of plan.sections) {
      expect(s.difficulty.easy + s.difficulty.medium + s.difficulty.hard).toBe(s.count);
      if (s.topics.length) expect(s.topics.reduce((a, t) => a + t.count, 0)).toBe(s.count);
    }
    const p = blueprintToParams(bp);
    expect(p.requireFull).toBe(true);
    expect(p.language).toBe("en");
    expect(p.useWeb).toBe(false);
    expect(p.count).toBe(c.total);
  });

  it("rejects bad requests", () => {
    const ok = BLUEPRINT_CASES[0].blueprint;
    expect(Blueprint.safeParse({ ...ok, sections: [{ name: "A", count: 61 }] }).success).toBe(false);
    expect(Blueprint.safeParse({ ...ok, sections: [{ name: "A", count: 40 }, { name: "B", count: 30 }] }).success).toBe(false);
    expect(Blueprint.safeParse({ ...ok, mix: { easy: 0, medium: 0, hard: 0 } }).success).toBe(false);
    expect(Blueprint.safeParse({ ...ok, marks: 1, negative: 2 }).success).toBe(false);
    expect(Blueprint.safeParse({ ...ok, language: "hi" }).success).toBe(false);
    expect(Blueprint.safeParse({ ...ok, sections: [] }).success).toBe(false);
  });

  it("topic weightage reaches the generator as plain instructions", () => {
    const p = blueprintToParams(Blueprint.parse(BLUEPRINT_CASES.find((c) => c.id === "topics-weighted")!.blueprint));
    expect(p.instructions).toMatch(/Percentages 40, Ratio 30, Averages 30/);
  });

  const paperFor = (bp: Blueprint): PaperItem[] =>
    planBlueprint(bp).sections.flatMap((s) => (["easy", "medium", "hard"] as const).flatMap((d) => Array.from({ length: s.difficulty[d] }, (_, i) => ({ section: s.name, topic: s.topics[i % Math.max(1, s.topics.length)]?.topic ?? "x", difficulty: d }))));

  it("a paper built to the plan complies; counts, mix and topics off the plan do not", () => {
    const bp = Blueprint.parse({ ...BLUEPRINT_CASES[0].blueprint });
    const items = paperFor(bp);
    expect(checkCompliance(items, bp)).toMatchObject({ ok: true, issues: [] });
    expect(checkCompliance(items.slice(1), bp).issues.join(" ")).toMatch(/has 19 questions, asked for 20/);
    expect(checkCompliance(items.map((i) => ({ ...i, difficulty: "easy" as const })), bp).ok).toBe(false);
    expect(checkCompliance([...items, { section: "Ghost", topic: "x", difficulty: "easy" }], bp).issues.join(" ")).toMatch(/no planned section/);
    const bt = Blueprint.parse(BLUEPRINT_CASES.find((c) => c.id === "topics-weighted")!.blueprint);
    expect(checkCompliance(paperFor(bt).map((i) => ({ ...i, topic: "Percentages" })), bt).issues.join(" ")).toMatch(/on "Ratio"/);
  });
});

describe("key separation", () => {
  it("the public projection has no key-bearing field", () => {
    const pub = toPublicQuestion("q1", q());
    expect(Object.keys(pub).sort()).toEqual(["id", "options", "question", "type"]);
    expect(JSON.stringify(pub)).not.toMatch(/explanation|answer|calc/);
  });

  it("the solver prompt contains the public question and never the key, explanation or expression", () => {
    const { system, prompt } = buildSolvePrompt([{ id: "q1", q: q({ explanation: "Twelve percent of two hundred fifty equals thirty exactly." }) }]);
    const all = `${system}\n${prompt}`;
    expect(all).toContain("What is 12% of 250?");
    expect(all).not.toMatch(/Twelve percent|12\*250|"answer"|numericAnswer|tolerance|explanation/);
  });

  it("the tripwire refuses key fields in any spelling and a pasted explanation", () => {
    for (const k of ["answer", "Answer_Index", "numericAnswer", "explanation", "correct", "calc", "tolerance", "wrongKey", "truth"]) expect(() => assertPublicModelInput([{ id: "q1", [k]: 1 }], "x", [])).toThrow(KeyLeak);
    expect(() => assertPublicModelInput([{ id: "q1", nested: { deep: [{ answer: 2 }] } }], "x", [])).toThrow(KeyLeak);
    expect(() => assertPublicModelInput([toPublicQuestion("q1", q())], "the worked solution: 12 times 250 divided by 100 is 30.", [q()])).toThrow(/explanation/);
    expect(() => assertPublicModelInput([toPublicQuestion("q1", q())], "ok", [q()])).not.toThrow();
  });
});

describe("recomputation and the ensemble", () => {
  it("recomputes arithmetic keys: agrees, disagrees, or says unchecked", () => {
    expect(recomputeKey(q()).status).toBe("agrees");
    expect(recomputeKey(q({ answer: 2 })).status).toBe("disagrees");
    expect(recomputeKey(q({ calc: undefined })).status).toBe("unchecked");
    expect(recomputeKey(q({ type: "numeric", options: [], answer: undefined, numericAnswer: 31, tolerance: 0 })).status).toBe("disagrees");
  });

  it("a numeric key nobody recomputed is flagged", () => {
    const n = q({ type: "numeric", options: [], answer: undefined, numericAnswer: 30, tolerance: 0, calc: undefined });
    expect(ensembleFlags(n, [{ solver: "solver 1", verdict: { id: "q1", choice: null, value: 30 } }]).join(" ")).toMatch(/could not be recomputed/);
  });

  it("the second solver adds only what is new, and two solvers that differ are a flag", () => {
    const agree = { id: "q1", choice: 1 };
    expect(ensembleFlags(q(), [{ solver: "solver 1", verdict: agree }, { solver: "solver 2", verdict: agree }])).toEqual([]);
    const f = ensembleFlags(q(), [{ solver: "solver 1", verdict: agree }, { solver: "solver 2", verdict: { id: "q1", choice: 2 } }]);
    expect(f.some((x) => x.startsWith("solver 2: Solver chose option C"))).toBe(true);
    expect(f.some((x) => /disagree with each other/.test(x))).toBe(true);
    expect(ensembleFlags(q(), [{ solver: "solver 1", verdict: agree }, { solver: "solver 2", verdict: undefined }]).join(" ")).toMatch(/solver 2: The independent solver did not answer/);
  });
});

describe("gold set (100 verified, 20 seeded wrong)", () => {
  const gold = loadGold();
  it("the committed fixture equals the generator's output, so it cannot drift", () => {
    expect(gold.map((g) => ({ id: g.id, wrongKey: g.wrongKey, truthOptionIndex: g.truthOptionIndex, question: g.question }))).toEqual(goldSet().map((g) => ({ id: g.id, wrongKey: g.wrongKey, truthOptionIndex: g.truth, question: g.q })));
    expect(gold).toHaveLength(100);
    expect(gold.filter((g) => g.wrongKey)).toHaveLength(20);
  });

  it("code recomputation catches 100 percent of seeded arithmetic errors and flags no correct arithmetic key", () => {
    const arithmetic = gold.filter((g) => g.question.calc);
    const seeded = arithmetic.filter((g) => g.wrongKey);
    expect(seeded.length).toBeGreaterThanOrEqual(15);
    for (const g of seeded) expect(recomputeKey(g.question).status, g.id).toBe("disagrees");
    for (const g of arithmetic.filter((x) => !x.wrongKey)) expect(recomputeKey(g.question).status, g.id).toBe("agrees");
  });

  it("no model-bound payload built from a gold question carries its key", () => {
    for (const g of gold) {
      const { system, prompt } = buildSolvePrompt([{ id: g.id, q: g.question }]);
      expect(`${system}${prompt}`).not.toContain(g.question.explanation);
    }
  });
});
