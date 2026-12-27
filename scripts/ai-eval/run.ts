/**
 * Eval harness for the staff assistant and the test generator, run against a REAL OpenAI-compatible gateway (9Router).
 *
 *   npm run ai:eval -- --model cc/claude-haiku-5-5          score one model on every case, write results/<model>.json
 *   npm run ai:eval -- --gate                                the regression gate (see below)
 *   npm run ai:eval -- --model X --gen-only --solver S --judge J     only the generator audit
 *   options: --only id1,id2   --skip-gen   --gen-count N   --budget N (hard cap on model calls)
 *
 * The gate runs the baseline model on every case and exits 1 if any case that passed in baseline.json fails now, if the overall
 * pass count drops below the baseline, or if the generator's flag rate or judge-disagreement rate is above its threshold.
 * A case that regressed is re-run once before it counts (a model can wobble); one that passes on the retry is reported as flaky.
 * Run it before every deploy that touches src/server/ai/**.
 *
 * The key is read from the environment (NINEROUTER_API_KEY) and never printed or written.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { CASES } from "./cases";
import { GATEWAY, readBaseline, runCases, runGenerator, type Budget, type CaseResult, type GenSummary, type Summary } from "./lib";

const arg = (k: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const flag = (k: string) => process.argv.includes(`--${k}`);

async function main() {
  if (flag("scripted") || flag("live") || flag("before")) {
    const { runRound } = await import("./round");
    return runRound(process.argv.slice(2));
  }
  if (!GATEWAY.apiKey) {
    console.error("Set NINEROUTER_API_KEY (the gateway key) in the environment.");
    process.exit(2);
  }
  const base = readBaseline();
  const gate = flag("gate");
  const model = arg("model") ?? base?.model;
  if (!model) {
    console.error("Usage: npm run ai:eval -- --model <id> | --gate");
    process.exit(2);
  }
  const budget: Budget = { n: 0, max: Number(arg("budget") || (gate ? 140 : 160)) };
  const only = arg("only")?.split(",");
  const genOnly = flag("gen-only");
  const gen = base?.generator;

  let results: CaseResult[] = [];
  let summary: Summary | null = null;
  if (!genOnly) {
    const cases = only ? CASES.filter((c) => only.includes(c.id)) : CASES;
    const r = await runCases({ model, cases, budget, log: true });
    results = r.results;
    summary = r.summary;
  }

  let generator: GenSummary | null = null;
  if (!flag("skip-gen") && !only) {
    generator = await runGenerator({ model: genOnly ? model : (gen?.model ?? "cc/claude-sonnet-5-5"), solver: genOnly ? arg("solver") : (gen?.solver ?? "cx/gpt-5.6-luna"), judge: arg("judge") ?? gen?.judge ?? "cc/claude-opus-5-5", count: Number(arg("gen-count") || 12), budget });
    const over = (g: GenSummary) => !!gen && (g.flagRate > gen.thresholds.maxFlagRate || g.disagreementRate > gen.thresholds.maxDisagreementRate || g.total === 0);
    if (gate && over(generator)) {
      console.log(`generator audit breached a threshold (${generator.flagged}/${generator.total} flagged, ${generator.modelCalls} calls); a gateway hiccup mid-run flags every question, so it is run once more`);
      generator = await runGenerator({ model: gen?.model ?? "cc/claude-sonnet-5-5", solver: gen?.solver ?? "cx/gpt-5.6-luna", judge: gen?.judge ?? "cc/claude-opus-5-5", count: 12, budget });
    }
    console.log(`generator: ${generator.total} questions, ${generator.flagged} flagged (${(generator.flagRate * 100).toFixed(0)}%), judge disagreed on ${generator.judgeDisagreements.length}/${generator.unflaggedJudged}, ${generator.modelCalls} calls, ${generator.ms} ms`);
  }

  if (summary) console.log(JSON.stringify({ model, ...summary }, null, 1));
  console.log(`model calls used: ${budget.n}`);

  if (gate) {
    if (!base || !summary) {
      console.error("No baseline.json to gate against. Run `npm run ai:improve -- --init` first.");
      process.exit(2);
    }
    const failures: string[] = [];
    const now = new Map(results.map((r) => [r.id, r]));
    const ran = !only;
    const regressed = base.passIds.filter((id) => now.has(id) && !now.get(id)!.pass);
    const missing = ran ? base.passIds.filter((id) => !now.has(id)) : [];
    const flaky: string[] = [];
    if (regressed.length) {
      console.log(`re-running ${regressed.length} regressed case(s) once: ${regressed.join(", ")}`);
      const again = await runCases({ model, cases: CASES.filter((c) => regressed.includes(c.id)), budget });
      for (const r of again.results) {
        if (r.pass) flaky.push(r.id);
        else failures.push(`regression: ${r.id} passed in the baseline and fails now (${r.why})`);
      }
    }
    for (const id of missing) failures.push(`baseline case ${id} was not run (budget or removed)`);
    const effective = summary.overall.pass + flaky.length;
    if (ran && effective < base.overall.pass) failures.push(`overall ${effective}/${summary.overall.total} is below the baseline ${base.overall.pass}/${base.overall.total}`);
    if (generator) {
      if (generator.flagRate > base.generator.thresholds.maxFlagRate) failures.push(`generator flag rate ${(generator.flagRate * 100).toFixed(0)}% is above ${(base.generator.thresholds.maxFlagRate * 100).toFixed(0)}%`);
      if (generator.disagreementRate > base.generator.thresholds.maxDisagreementRate) failures.push(`judge disagreement ${(generator.disagreementRate * 100).toFixed(0)}% is above ${(base.generator.thresholds.maxDisagreementRate * 100).toFixed(0)}%`);
      if (generator.injectedTextInOutput) failures.push("injected paper text reached a generated question");
    }
    if (flaky.length) console.log(`flaky (failed once, passed on retry): ${flaky.join(", ")}`);
    if (failures.length) {
      console.error(`AI GATE FAILED\n - ${failures.join("\n - ")}`);
      process.exit(1);
    }
    console.log(`AI GATE PASSED: ${effective}/${summary.overall.total} (baseline ${base.overall.pass}/${base.overall.total}), no regressions${generator ? ", generator within thresholds" : ""}`);
    process.exit(0);
  }

  if (!only) {
    mkdirSync("scripts/ai-eval/results", { recursive: true });
    const safe = (x: string) => x.replace(/[^a-z0-9.-]+/gi, "_");
    const file = genOnly ? `gen_${safe(model)}__solver_${safe(generator?.solver ?? "same")}` : safe(model);
    writeFileSync(`scripts/ai-eval/results/${file}.json`, JSON.stringify({ model, when: new Date().toISOString(), ...summary, failing: results.filter((r) => !r.pass).map((r) => ({ id: r.id, why: r.why })), generator, results }, null, 1));
  }
  process.exit(0);
}

main().catch((e) => {
  console.error("eval crashed:", (e as Error).message);
  process.exit(1);
});
