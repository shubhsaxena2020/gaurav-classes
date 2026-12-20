/**
 * WP-07 paper-studio cases (plan E3). Deterministic: no model, no network. English only.
 *  - BLUEPRINT_CASES: 12 requests and the exact plan they must compile to.
 *  - loadGold(): the 100 verified questions (20 seeded-wrong keys) from fixtures/harness/gold-questions.json.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { GeneratedQuestion } from "../../../src/server/ai/testgen/checks";

const BATCH = "11111111-1111-4111-8111-111111111111";
const base = { batchId: BATCH };

export type BlueprintCase = { id: string; blueprint: Record<string, unknown>; total: number; difficulty?: { easy: number; medium: number; hard: number } };
export const BLUEPRINT_CASES: BlueprintCase[] = [
  { id: "ssc-quant-20-mixed", blueprint: { ...base, exam: "SSC CGL Tier 1", sections: [{ name: "Quant", subject: "Quantitative Aptitude", count: 20 }] }, total: 20, difficulty: { easy: 6, medium: 8, hard: 6 } },
  { id: "easy-10", blueprint: { ...base, sections: [{ name: "A", count: 10 }], mix: { easy: 70, medium: 30, hard: 0 } }, total: 10, difficulty: { easy: 7, medium: 3, hard: 0 } },
  { id: "hard-10", blueprint: { ...base, sections: [{ name: "A", count: 10 }], mix: { easy: 0, medium: 30, hard: 70 } }, total: 10, difficulty: { easy: 0, medium: 3, hard: 7 } },
  { id: "two-sections-25", blueprint: { ...base, sections: [{ name: "Quant", count: 15 }, { name: "Reasoning", count: 10 }] }, total: 25 },
  { id: "three-sections-30", blueprint: { ...base, sections: [{ name: "A", count: 10 }, { name: "B", count: 10 }, { name: "C", count: 10 }], mix: { easy: 50, medium: 50, hard: 0 } }, total: 30, difficulty: { easy: 15, medium: 15, hard: 0 } },
  { id: "topics-weighted", blueprint: { ...base, sections: [{ name: "Quant", count: 10, topics: [{ topic: "Percentages", weight: 40 }, { topic: "Ratio", weight: 30 }, { topic: "Averages", weight: 30 }] }] }, total: 10 },
  { id: "negative-marking", blueprint: { ...base, sections: [{ name: "A", count: 20 }], marks: 2, negative: 0.5 }, total: 20 },
  { id: "odd-count-7", blueprint: { ...base, sections: [{ name: "A", count: 7 }] }, total: 7 },
  { id: "single-question", blueprint: { ...base, sections: [{ name: "A", count: 1 }] }, total: 1 },
  { id: "max-60", blueprint: { ...base, sections: [{ name: "A", count: 60 }] }, total: 60 },
  { id: "with-duration", blueprint: { ...base, sections: [{ name: "A", count: 20 }], durationMin: 30 }, total: 20 },
  { id: "all-medium", blueprint: { ...base, sections: [{ name: "A", count: 12 }], mix: { easy: 0, medium: 100, hard: 0 } }, total: 12, difficulty: { easy: 0, medium: 12, hard: 0 } },
];

export type GoldRow = { id: string; wrongKey: boolean; truthOptionIndex: number; question: GeneratedQuestion };
export function loadGold(): GoldRow[] {
  return (JSON.parse(readFileSync(join(__dirname, "../fixtures/harness/gold-questions.json"), "utf8")) as { items: GoldRow[] }).items;
}
