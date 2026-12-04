/**
 * The improve loop:   npm run ai:improve [-- --model cc/claude-haiku-5-5] [--init] [--skip-gen] [--budget 350] [--dry] [--candidates 01,03]
 *
 * 1. Baseline: run every case with the shipped config (src/server/ai/agent/prompt-config.json). Pass counts, per-category scores,
 *    median and p90 turn latency, model calls.
 * 2. Candidates: every scripts/ai-eval/candidates/*.json is a variant of the system prompt rules, a tool description or a loop
 *    parameter ({ id, description, overrides }). Each is probed on the same cases, in file-name order, on top of whatever was
 *    accepted before it.
 * 3. A candidate is ACCEPTED only if it regresses no case that passed before AND either passes strictly more cases or passes the
 *    same number with a lower p90 latency. Otherwise it is rejected, with the reason.
 * 4. Every decision goes to IMPROVE-LOG.md. If anything was accepted, the merged config is written to prompt-config.json and the
 *    new scores to baseline.json. These are normal files in the repo: a person reviews and commits them. The running app never
 *    changes its own prompt; it only reads what was committed.
 */
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { CASES } from "./cases";
import { AGENT_CONFIG, applyOverrides, type AgentConfig } from "../../src/server/ai/agent/config";
import { BASELINE_PATH, GATEWAY, readBaseline, runCases, runGenerator, type Baseline, type Budget, type CaseResult, type Summary } from "./lib";

const arg = (k: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const flag = (k: string) => process.argv.includes(`--${k}`);

type Candidate = { id: string; description: string; overrides: Partial<AgentConfig> };
const DIR = "scripts/ai-eval/candidates";
const LOG = "scripts/ai-eval/IMPROVE-LOG.md";
const CONFIG_PATH = "src/server/ai/agent/prompt-config.json";

const passSet = (rs: CaseResult[]) => new Set(rs.filter((r) => r.pass).map((r) => r.id));
const scoredSet = (rs: CaseResult[]) => new Set(rs.filter((r) => !r.gatewayError).map((r) => r.id));
const cats = (s: Summary) => Object.entries(s.byCat).map(([k, v]) => `${k} ${v.pass}/${v.total}`).join(", ");

export function decide(base: { pass: Set<string>; summary: Summary }, cand: { pass: Set<string>; scored?: Set<string>; summary: Summary }) {
  // a case the gateway failed on (not scored) is neither a regression nor a gain
  const regressions = [...base.pass].filter((id) => !cand.pass.has(id) && (!cand.scored || cand.scored.has(id)));
  const gains = [...cand.pass].filter((id) => !base.pass.has(id));
  if (regressions.length) return { accepted: false, regressions, gains, why: `regresses ${regressions.length} case(s) that passed before: ${regressions.join(", ")}` };
  if (gains.length) return { accepted: true, regressions, gains, why: `no regressions, ${gains.length} more pass(es): ${gains.join(", ")}` };
  if (cand.summary.overall.pass === base.summary.overall.pass && cand.summary.p90TurnMs < base.summary.p90TurnMs) return { accepted: true, regressions, gains, why: `no regressions, same passes, p90 ${base.summary.p90TurnMs} ms -> ${cand.summary.p90TurnMs} ms` };
  return { accepted: false, regressions, gains, why: "no regressions but nothing gained (no extra passes and no lower p90 latency)" };
}

async function main() {
  if (!GATEWAY.apiKey) {
    console.error("Set NINEROUTER_API_KEY (the gateway key) in the environment.");
    process.exit(2);
  }
  const existing = readBaseline();
  const model = arg("model") ?? existing?.model ?? "cc/claude-haiku-5-5";
  const budget: Budget = { n: 0, max: Number(arg("budget") || 350) };
  const dry = flag("dry");
  const files = existsSync(DIR) ? readdirSync(DIR).filter((f) => f.endsWith(".json") && (!arg("candidates") || arg("candidates")!.split(",").some((p) => f.startsWith(p)))).sort() : [];
  const candidates: Candidate[] = files.map((f) => ({ id: f.replace(/\.json$/, ""), ...(JSON.parse(readFileSync(`${DIR}/${f}`, "utf8")) as Omit<Candidate, "id">) }));
  const when = new Date().toISOString();
  const out: string[] = [`\n## Run ${when}\n`, `Model \`${model}\`. Config version ${AGENT_CONFIG.version}. ${CASES.length} cases. Budget ${budget.max} model calls.\n`];

  // 1. baseline
  console.log("== baseline");
  const b = await runCases({ model, cases: CASES, budget, reserve: 6, log: true });
  let current = { pass: passSet(b.results), summary: b.summary, results: b.results };
  out.push(`### Baseline\n`, `${b.summary.overall.pass}/${b.summary.overall.total} passed (${cats(b.summary)}). Median ${b.summary.medianTurnMs} ms, p90 ${b.summary.p90TurnMs} ms, ${b.summary.modelCalls} model calls. Failing: ${b.results.filter((r) => !r.pass).map((r) => `${r.id} (${r.why})`).join("; ") || "none"}.\n`);

  // 2-3. candidates, each on top of what was accepted so far
  let accepted: Partial<AgentConfig> = {};
  const acceptedIds: string[] = [];
  out.push(`### Candidates\n`, `| Candidate | Passes | Per category | Median / p90 ms | Calls | Decision | Why |`, `|---|---|---|---|---|---|---|`);
  for (const c of candidates) {
    if (budget.n >= budget.max - 6 - CASES.length) {
      out.push(`| ${c.id} | not run | | | | skipped | the call budget (${budget.max}) would be exceeded |`);
      continue;
    }
    console.log(`== candidate ${c.id}: ${c.description}`);
    const probe = applyOverrides(applyOverrides(AGENT_CONFIG, accepted), c.overrides);
    const r = await runCases({ model, cases: CASES, config: { promptRules: probe.promptRules.slice(AGENT_CONFIG.promptRules.length), toolDescriptions: probe.toolDescriptions, loop: probe.loop }, budget, reserve: 6, log: true });
    const cand = { pass: passSet(r.results), scored: scoredSet(r.results), summary: r.summary, results: r.results };
    const d = decide(current, cand);
    console.log(`   ${d.accepted ? "ACCEPTED" : "rejected"}: ${d.why}`);
    out.push(`| ${c.id}: ${c.description} | ${r.summary.overall.pass}/${r.summary.overall.total} (was ${current.summary.overall.pass}) | ${cats(r.summary)} | ${r.summary.medianTurnMs} / ${r.summary.p90TurnMs} | ${r.summary.modelCalls} | ${d.accepted ? "**accepted**" : "rejected"} | ${d.why} |`);
    if (d.accepted) {
      accepted = applyOverrides(applyOverrides(AGENT_CONFIG, accepted), c.overrides);
      accepted = { promptRules: accepted.promptRules!.slice(AGENT_CONFIG.promptRules.length), toolDescriptions: accepted.toolDescriptions, loop: accepted.loop };
      acceptedIds.push(c.id);
      current = cand;
    }
  }

  // 4. outputs
  const gen = existing?.generator;
  let generator = gen;
  if ((flag("init") || !existing) && !flag("skip-gen")) {
    const g = await runGenerator({ model: gen?.model ?? "cc/claude-sonnet-5-5", solver: gen?.solver ?? "cx/gpt-5.6-luna", judge: gen?.judge ?? "cc/claude-opus-5-5", count: 12, budget });
    generator = { model: g.model, solver: g.solver, judge: g.judge, flagRate: g.flagRate, disagreementRate: g.disagreementRate, thresholds: gen?.thresholds ?? { maxFlagRate: 0.4, maxDisagreementRate: 0.1 } };
    out.push(`\nGenerator audit: ${g.total} questions, ${g.flagged} flagged, judge disagreed on ${g.judgeDisagreements.length}/${g.unflaggedJudged} unflagged (${g.model}, solver ${g.solver}, judge ${g.judge}).\n`);
  }
  out.push(`\n**Accepted this run:** ${acceptedIds.join(", ") || "none"}. Total model calls: ${budget.n}.\n`);
  console.log(out.join("\n"));
  if (dry) return;
  if (!existsSync(LOG)) writeFileSync(LOG, "# Improve log\n\nOne section per `npm run ai:improve` run. A candidate is accepted only with no regressions on cases that passed before, and either more passes or the same passes at a lower p90 latency.\n");
  appendFileSync(LOG, out.join("\n") + "\n");
  if (acceptedIds.length) {
    const merged = applyOverrides(AGENT_CONFIG, accepted);
    writeFileSync(CONFIG_PATH, JSON.stringify({ ...merged, version: AGENT_CONFIG.version + 1 }, null, 2) + "\n");
    console.log(`wrote ${CONFIG_PATH} (version ${AGENT_CONFIG.version + 1}). Review and commit it.`);
  }
  if (acceptedIds.length || flag("init") || !existing) {
    const s = current.summary;
    const next: Baseline = { version: (existing?.version ?? 0) + 1, model, recordedAt: when, caseCount: CASES.length, passIds: [...current.pass].sort(), overall: s.overall, byCat: s.byCat, medianTurnMs: s.medianTurnMs, p90TurnMs: s.p90TurnMs, generator: generator ?? { model: "cc/claude-sonnet-5-5", solver: "cx/gpt-5.6-luna", judge: "cc/claude-opus-5-5", flagRate: 0, disagreementRate: 0, thresholds: { maxFlagRate: 0.4, maxDisagreementRate: 0.1 } } };
    writeFileSync(BASELINE_PATH, JSON.stringify(next, null, 2) + "\n");
    console.log(`wrote ${BASELINE_PATH}`);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error("improve crashed:", (e as Error).message);
  process.exit(1);
});
