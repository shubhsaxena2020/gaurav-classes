/** Writes scripts/ai-eval/fixtures/harness/gold-questions.json from the deterministic gold set (WP-14 generator): 100 items, 20 with a seeded wrong key. Run: npx tsx scripts/ai-eval/harness/gen-gold.ts */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { goldSet } from "../../harness-gate/paper-quality";

const items = goldSet().map((g) => ({ id: g.id, wrongKey: g.wrongKey, truthOptionIndex: g.truth, question: g.q }));
writeFileSync(join(__dirname, "../fixtures/harness/gold-questions.json"), `${JSON.stringify({ note: "Truth is known by construction. 20 items carry a deliberately wrong key (wrongKey: true). Never feed `question.answer` or `question.explanation` to a model.", items }, null, 1)}\n`);
console.log(`wrote ${items.length} items, ${items.filter((i) => i.wrongKey).length} seeded wrong`);
