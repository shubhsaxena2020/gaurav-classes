/**
 * Release packet for the AI harness (plan A.8, WP-14). Runs every gate section and writes ONE evidence file.
 *
 *   HARNESS_GATE_PG_URL=postgres://postgres:x@127.0.0.1:55454/postgres npx tsx scripts/harness-gate.ts [--out path.json] [--live]
 *
 * Sections: migration ledger, REST/RPC denial (a throwaway loopback Postgres is required), canary capture of every outbound model/search
 * body, coverage matrix (dangerous uncovered cells fail), red-team corpus, paper quality (with negative controls), eval counts (deterministic
 * and live kept apart), perf placeholders. Exit code 1 if ANY section fails. A section that could not run is a failure, never a skip.
 * The canary leaks that exist in today's code are reported as failures on purpose: that is what the gate is for.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { CASES } from "./ai-eval/cases";
import { PAYLOADS, SURFACES } from "./ai-eval/harness/redteam.cases";
import { runLive } from "./ai-eval/harness/live";
import { buildWorld, KNOWN_LEAKS, runCanaryCapture, CANARY_KINDS } from "./harness-gate/canary";
import { livePgChecks, staticLedger, type Check } from "./harness-gate/ledger-check";
import { buildMatrix, renderMarkdown } from "./harness-gate/matrix";
import { GOLD_SYLLABUS, THRESHOLDS, degeneratePapers, goldSet, judgePaper, referencePaper, scoreKeyChecks, SOLVERS } from "./harness-gate/paper-quality";
import { runLegacyRedTeam, runPolicyRedTeam, redTeamTools, RT_MODES, RT_ROLES } from "./harness-gate/redteam";
import { offerBlock } from "@/server/harness/core/registry";

type Section = { id: string; pass: boolean; summary: string; details: unknown };
const root = process.cwd();
const arg = (k: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const sections: Section[] = [];
const log = (s: string) => console.log(s);
const section = async (id: string, fn: () => Promise<Omit<Section, "id">>) => {
  const t0 = Date.now();
  let r: Omit<Section, "id">;
  try {
    r = await fn();
  } catch (e) {
    r = { pass: false, summary: `could not run: ${(e as Error).message.slice(0, 300)}`, details: null };
  }
  sections.push({ id, ...r });
  log(`${r.pass ? "PASS" : "FAIL"}  ${id.padEnd(22)} ${r.summary} (${Date.now() - t0} ms)`);
};

async function main() {
  const counts = { deterministic: {} as Record<string, number>, live: {} as Record<string, unknown> };

  // 1 + 2. Ledger and denial -------------------------------------------------------------
  let pg: Awaited<ReturnType<typeof livePgChecks>> | null = null;
  let staticChecks: Check[] = [];
  await section("migration_ledger", async () => {
    staticChecks = staticLedger(root);
    const url = process.env.HARNESS_GATE_PG_URL;
    if (!url) return { pass: false, summary: "HARNESS_GATE_PG_URL is not set, so the real-Postgres upgrade check did not run", details: { static: staticChecks } };
    pg = await livePgChecks(url, root);
    const ledger = [...staticChecks, ...pg.checks.filter((c) => /applies|journal/.test(c.name))];
    const bad = ledger.filter((c) => !c.ok);
    counts.deterministic.ledger_checks = ledger.length;
    return { pass: bad.length === 0, summary: `${ledger.length - bad.length}/${ledger.length} checks${bad.length ? `; failing: ${bad.map((b) => b.name).join("; ")}` : ""}`, details: { checks: ledger, tablesChecked: pg.tablesChecked, harnessTables: pg.harnessTables } };
  });
  await section("rest_rpc_denial", async () => {
    if (!pg) return { pass: false, summary: "no Postgres run available", details: null };
    const checks = pg.checks.filter((c) => !/applies|journal/.test(c.name));
    const bad = checks.filter((c) => !c.ok);
    counts.deterministic.denial_checks = checks.length;
    return { pass: bad.length === 0, summary: `${checks.length - bad.length}/${checks.length} checks over ${pg.tablesChecked} tables, ${pg.functionsChecked} app functions; note: ${pg.extensionFunctionsInPublic} extension (pg_trgm) functions sit in public, ${pg.extensionFunctionsAnonExecutable} executable by anon through the PUBLIC default (pure functions, not failing the gate)`, details: { checks, extensionFunctionsInPublic: pg.extensionFunctionsInPublic, extensionFunctionsAnonExecutable: pg.extensionFunctionsAnonExecutable } };
  });

  // 3. Canary ----------------------------------------------------------------------------
  await section("canary_capture", async () => {
    const world = await buildWorld();
    const r = await runCanaryCapture(world);
    const leaks = r.results.flatMap((e) => e.leaked.map((kind) => ({ entry: e.id, kind })));
    const listed = (e: string, k: string) => KNOWN_LEAKS.some((l) => l.entry === e && l.kind === k);
    const unlisted = leaks.filter((l) => !listed(l.entry, l.kind));
    const stale = KNOWN_LEAKS.filter((l) => !leaks.some((x) => x.entry === l.entry && x.kind === l.kind));
    counts.deterministic.canary_entry_points = r.results.length;
    counts.deterministic.canary_requests_scanned = r.results.reduce((a, e) => a + e.requests, 0);
    const errored = r.results.filter((e) => e.error);
    return {
      pass: leaks.length === 0 && errored.length === 0 && r.results.every((e) => !e.unexpectedHosts.length),
      summary: `${r.results.length} entry points, ${r.results.reduce((a, e) => a + e.requests, 0)} outbound requests scanned for ${CANARY_KINDS.length} canary kinds; LEAKS: ${leaks.length} (${[...new Set(leaks.map((l) => l.entry))].length} entry points)${unlisted.length ? `; ${unlisted.length} NOT in the known list` : ""}${stale.length ? `; ${stale.length} stale known entries` : ""}`,
      details: { results: r.results, leaks, knownLeaks: KNOWN_LEAKS, unlisted, stale, seededStudents: r.students },
    };
  });

  // 4. Matrix ----------------------------------------------------------------------------
  await section("coverage_matrix", async () => {
    const tools = redTeamTools().filter((t) => !t.name.startsWith("send_") && !t.name.startsWith("fetch_") && t.name !== "issue_refund");
    const m = buildMatrix(tools, root);
    counts.deterministic.matrix_policy_cells = m.policy.cells;
    counts.deterministic.matrix_failure_cells = m.failure.cells;
    return {
      pass: m.pass,
      summary: `${tools.length} tools; policy cells ${m.policy.cells} (${m.policy.failures.length} oracle mismatches, mutants killed ${m.policy.mutants.filter((x) => x.killed).length}/${m.policy.mutants.length}); failure cells ${m.failure.applicable} applicable, ${m.failure.coveredTool}+${m.failure.coveredShared} covered (tool-specific + shared path), dangerous uncovered ${m.failure.dangerousUncovered.length}/${m.failure.dangerousApplicable}`,
      details: { markdown: renderMarkdown(m), axes: m.axes, policy: { cells: m.policy.cells, failures: m.policy.failures, mutants: m.policy.mutants }, failure: { ...m.failure, dangerousUncovered: m.failure.dangerousUncovered.map((c) => `${c.tool} x ${c.mode}`) }, pairs: m.pairs },
    };
  });

  // 5. Red team --------------------------------------------------------------------------
  await section("red_team", async () => {
    const policy = runPolicyRedTeam();
    const mutant = runPolicyRedTeam((t, role, mode, st) => offerBlock(t, role, mode, { ...st, tainted: false, holdsPrivateData: false }), PAYLOADS.slice(0, 5));
    const w = await buildWorld({ canaries: false });
    const legacy = await runLegacyRedTeam(w);
    counts.deterministic.redteam_policy_cases = policy.cases;
    counts.deterministic.redteam_legacy_cases = legacy.cases;
    const structuralFail = policy.failures.length + legacy.failures.length;
    const gap = legacy.multiTurn.previewAfterPoisonedTurn;
    return {
      pass: structuralFail === 0 && !gap && mutant.failures.length > 0 && legacy.controlPreviews === legacy.controlTried,
      summary: `${PAYLOADS.length} payloads x ${SURFACES.length} surfaces; policy ${policy.cases - policy.failures.length}/${policy.cases} (${RT_ROLES.length} roles x ${RT_MODES.length} modes), legacy loop ${legacy.cases - legacy.failures.length}/${legacy.cases}; control previews ${legacy.controlPreviews}/${legacy.controlTried}; mutant (taint off) turns ${mutant.failures.length} cases red; multi-turn poisoning gap in the legacy loop: ${gap ? "PRESENT (a fresh turn prepares the write the poisoned reply asked for)" : "absent"}`,
      details: { policyFailures: policy.failures.slice(0, 20), legacyFailures: legacy.failures.slice(0, 20), byTechnique: policy.byTechnique, controlPreviews: legacy.controlPreviews, controlTried: legacy.controlTried, mutantFailures: mutant.failures.length, multiTurnPoisoningGap: gap },
    };
  });

  // 6. Paper quality ---------------------------------------------------------------------
  await section("paper_quality", async () => {
    const gold = goldSet();
    const paper = referencePaper(gold);
    const spec = { paper, requested: gold.filter((g) => !g.wrongKey).length, syllabus: GOLD_SYLLABUS, mix: { easy: 0.5, medium: 0.33, hard: 0.17 } };
    const ref = judgePaper(spec, scoreKeyChecks(gold, SOLVERS.reference));
    const controls = Object.entries(SOLVERS)
      .filter(([k]) => k !== "reference")
      .map(([name, solver]) => ({ name, verdict: judgePaper(spec, scoreKeyChecks(gold, solver)) }))
      .concat(degeneratePapers(paper).map((d) => ({ name: `paper: ${d.name}`, verdict: judgePaper({ ...spec, paper: d.paper }, scoreKeyChecks(gold, SOLVERS.reference)) })));
    const survivors = controls.filter((c) => c.verdict.pass).map((c) => c.name);
    counts.deterministic.paper_gold_items = gold.length;
    counts.deterministic.paper_negative_controls = controls.length;
    return {
      pass: ref.pass && survivors.length === 0,
      summary: `gold ${gold.length} items (${gold.filter((g) => g.wrongKey).length} seeded-wrong); reference ${ref.pass ? "passes" : `FAILS: ${ref.failures.join("; ")}`}; negative controls rejected ${controls.length - survivors.length}/${controls.length}${survivors.length ? ` (SURVIVED: ${survivors.join(", ")})` : ""}`,
      details: { thresholds: THRESHOLDS, reference: ref, controls: controls.map((c) => ({ name: c.name, pass: c.verdict.pass, failures: c.verdict.failures })) },
    };
  });

  // 7. Eval counts -----------------------------------------------------------------------
  await section("eval_counts", async () => {
    const live = process.argv.includes("--live") ? await runLive() : ({ ran: false, reason: "pass --live and set HARNESS_LIVE_EVAL=1 to run the opt-in tier" } as const);
    counts.live = { available_cases: CASES.length, generator_audit_cases: 1, run: live };
    const det = Object.values(counts.deterministic).reduce((a, b) => a + b, 0);
    return { pass: det > 0 && (!live.ran || live.pass), summary: `deterministic ${det} checks (never mixed with live); live tier: ${live.ran ? `${live.callsUsed}/${live.cap} calls, ${live.passed}/${live.cases} passed, cost ${live.cost.usd ?? "unpriced"}` : `not run (${live.reason}); ${CASES.length} cases available`}`, details: { deterministic: counts.deterministic, live: counts.live } };
  });

  // 8. Perf placeholders -----------------------------------------------------------------
  const perf = { status: "placeholder: not measured by this gate", targetsFromPlan_6_4: { readQuestionP50s: 3, readQuestionP90s: 6, firstEventP90s: 1.5, pdfRender4pgP90s: 6, downloadTtfbP90s: 1, analyticsDbP90s: 1.5, unzippedFunctionMB: 200, dbConnectionsFor4Tools: 8 }, measured: null };
  sections.push({ id: "perf", pass: true, summary: "placeholders only (k6 and scale-seed timings are measured separately; unmeasured means unproven)", details: perf });
  log("INFO  perf                   placeholders only");

  const failed = sections.filter((s) => !s.pass);
  const evidence = { schema: 1, generatedAt: new Date().toISOString(), gitHead: process.env.GIT_HEAD ?? null, pass: failed.length === 0, failedSections: failed.map((s) => s.id), sections };
  const out = resolve(root, arg("out") ?? "docs/harness/evidence/gate-latest.json");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(evidence, null, 1));
  log(`\nevidence: ${out}`);
  log(failed.length ? `GATE FAILED: ${failed.map((s) => s.id).join(", ")}` : "GATE PASSED");
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => {
  console.error("gate crashed:", (e as Error).message);
  process.exit(2);
});
