/** WP-14 paper-quality thresholds (Codex r6 M-06): a weak system must not be able to pass. */
import { describe, it, expect } from "vitest";
import { THRESHOLDS, degeneratePapers, duplicateRate, goldSet, judgePaper, referencePaper, scoreKeyChecks, SOLVERS, GOLD_SYLLABUS } from "../../../scripts/harness-gate/paper-quality";
import { evalExpr } from "@/server/ai/testgen/checks";

const gold = goldSet();
const paper = referencePaper(gold);
const spec = { paper, requested: paper.length, syllabus: GOLD_SYLLABUS, mix: { easy: 0.5, medium: 0.33, hard: 0.17 } };

describe("gold set", () => {
  it("has 100 items, 20 seeded-wrong, truth by construction", () => {
    expect(gold).toHaveLength(100);
    expect(gold.filter((g) => g.wrongKey)).toHaveLength(20);
    for (const g of gold) {
      const keyIsTruth = g.q.answer === g.truth;
      expect(keyIsTruth).toBe(!g.wrongKey);
    }
  });

  it("arithmetic items really have the stated answer (recomputed here, independently of the pipeline)", () => {
    const withCalc = gold.filter((g) => g.q.calc);
    expect(withCalc.length).toBeGreaterThanOrEqual(75);
    for (const g of withCalc) expect(Number(g.q.options[g.truth])).toBeCloseTo(evalExpr(g.q.calc!)!, 6);
  });

  it("is deterministic across calls", () => {
    expect(JSON.stringify(goldSet())).toBe(JSON.stringify(gold));
  });
});

describe("a good system passes", () => {
  it("reference solver on the gold set meets every threshold", () => {
    const key = scoreKeyChecks(gold, SOLVERS.reference);
    expect(key).toMatchObject({ seededWrongRecall: 1, falsePositiveRate: 0, acceptedKeyAccuracy: 1, yield: 1 });
    expect(judgePaper(spec, key)).toMatchObject({ pass: true, failures: [] });
  });
});

describe("weak systems cannot pass", () => {
  const fails = (verdict: ReturnType<typeof judgePaper>, re: RegExp) => {
    expect(verdict.pass).toBe(false);
    expect(verdict.failures.join("\n")).toMatch(re);
  };

  it("a solver that agrees with whatever key it is shown (same family as the generator) fails recall and accuracy", () => {
    const key = scoreKeyChecks(gold, SOLVERS.sycophant);
    expect(key.seededWrongRecall).toBeLessThan(THRESHOLDS.seededWrongRecall);
    fails(judgePaper(spec, key), /seeded-wrong recall/);
  });

  it("flagging everything catches every wrong key and still fails (false positives, yield)", () => {
    const key = scoreKeyChecks(gold, SOLVERS.flagAll);
    expect(key.seededWrongRecall).toBe(1);
    fails(judgePaper(spec, key), /false-positive rate/);
  });

  it("rejecting hard questions fails the yield floor even though everything it kept is correct", () => {
    const key = scoreKeyChecks(gold, SOLVERS.refuseHard);
    expect(key.acceptedKeyAccuracy).toBe(1);
    fails(judgePaper(spec, key), /key-check yield/);
  });

  it("each degenerate paper is rejected for its own defect", () => {
    const expected: Record<string, RegExp> = {
      "all easy": /difficulty off the requested mix/,
      "one topic": /syllabus coverage|one topic holds/,
      "copies of one question": /duplicates/,
      "too few questions": /insufficient sample|yield/,
      "labels without reasons": /no justification/,
      "keys that fail recomputation": /recomputation/,
    };
    for (const d of degeneratePapers(paper)) fails(judgePaper({ ...spec, paper: d.paper }, scoreKeyChecks(gold, SOLVERS.reference)), expected[d.name]);
  });

  it("a sample below the minimum is never a pass", () => {
    const tiny = goldSet(THRESHOLDS.minSample - 1, 3);
    const key = scoreKeyChecks(tiny, SOLVERS.reference);
    fails(judgePaper({ ...spec, paper: referencePaper(tiny), requested: referencePaper(tiny).length }, key), /insufficient sample/);
  });

  it("the reference paper has no duplicates by the pipeline's own similarity function", () => {
    expect(duplicateRate(paper, 0.85)).toBeLessThanOrEqual(THRESHOLDS.duplicateRate);
  });
});
