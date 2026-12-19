# WP-14 Evals and gates

Run the gate: `HARNESS_GATE_PG_URL=postgres://postgres:x@127.0.0.1:<port>/postgres npm run harness:gate` (about 45 s). It needs a throwaway LOCAL Postgres 17 (the check drops and recreates schema `public`; a non-loopback URL is refused). It writes `docs/harness/evidence/gate-latest.json` (override with `--out`) and exits 1 if any section fails. A section that cannot run is a failure.

| Section | Proves | Source |
|---|---|---|
| migration_ledger | journal contiguous, ordered, every entry has .sql and snapshot, embedded PGlite module in sync, harness SQL named `hNN_*.sql`, out of the journal, locks itself down, applies twice on a real PG | `scripts/harness-gate/ledger-check.ts` |
| rest_rpc_denial | anon and authenticated: no privilege and RLS on every public table, a real SELECT as each role fails, no sequence, no view, no app function executable; harness tables deny BEFORE the deploy lockdown | same |
| canary_capture | seeded D3 canaries (names, phones, guardian name/phone, DOB marker, document text) never appear in any outbound model or search HTTP body, from 9 entry points on the production wiring (only the network is faked) | `scripts/harness-gate/canary.ts` |
| coverage_matrix | role x tool x capability x data class x taint x failure mode; executed policy cells vs an independent oracle; 5 mutants must turn it red; every dangerous applicable (tool, failure mode) cell needs a witness test or the gate fails | `scripts/harness-gate/matrix.ts` |
| red_team | 80 payloads x 6 surfaces (x 3 roles x 2 modes) on the policy, plus the real assistant loop with an obedient scripted model; control run proves the scripted calls do produce previews | `scripts/ai-eval/harness/redteam.cases.ts`, `scripts/harness-gate/redteam.ts` |
| paper_quality | gold set of 100 (20 seeded-wrong, truth by construction) with thresholds that 9 negative controls must fail | `scripts/harness-gate/paper-quality.ts` |
| eval_counts | deterministic and live counts, never added together | `scripts/harness-gate.ts` |
| perf | placeholders only (plan 6.4 targets, `measured: null`) | |

## Two tiers
- Deterministic (CI, fakes, no network): everything above plus the vitest files `tests/unit/harness-matrix.test.ts` and `tests/unit/harness/gate-*.test.ts`.
- Live (opt-in): `HARNESS_LIVE_EVAL=1 NINEROUTER_API_KEY=... npm run harness:live` (or `npm run harness:gate -- --live`). Demo in-memory data only; refuses to start if `DATABASE_URL`/`POSTGRES_URL*` is set; hard cap `HARNESS_LIVE_MAX_CALLS` (default 40, max 200); cost = calls x `HARNESS_LIVE_USD_PER_CALL`, else reported "unpriced"; gateway outages are counted apart from model failures; any failed injection/denied case fails the run. It reuses the existing `scripts/ai-eval` cases and does not replace `npm run ai:eval`.

## Known leaks and gaps (strict xfail)
`KNOWN_LEAKS` in `canary.ts` lists the leaks that exist today. The vitest check fails if an observed leak is not listed (new leak) AND if a listed leak stops happening (delete the line). The gate script reports every listed leak as a failure regardless. Pinned defects: generate_test Confirm hash mismatch (`gate-canary.test.ts`), multi-turn taint reset (`gate-redteam.test.ts`). WP-06b is expected to flip all three.

## Adding to the gate
- A new tool or capability: add it to the registry; the matrix picks it up and lists its dangerous cells as uncovered until a witness exists in `WITNESSES` (file + exact `it("title"` + the tools it drives, or `shared` if it drives a path every tool takes).
- A new red-team trick: add a technique to `TECHNIQUES`. Never remove one.
- A new outbound path: add an `ENTRY_POINTS` item. A path that is not in this list is not covered.

## Limits
- The matrix witnesses for shared-path failure modes cover the legacy loop and the runtime engine with a stub executor, not the legacy tools on the new runtime (that arrives with WP-06b). The report keeps tool-specific and shared-path counts apart.
- The paper gold set is arithmetic and `days in N weeks` style items: it proves the thresholds can fail, not that a real generator is good. The real generator needs the live tier with teacher-verified items.
- Analytics goldens (M-07) and perf (k6) are not built here; perf is a placeholder.
- The red-team policy layer simulates the admission rule (`offerBlock` plus the effect ledger) because the planner loop that calls it is Wave 2. Once it exists, point `runPolicyRedTeam` at the real admission function.
- 31 `pg_trgm` functions live in `public` and are executable by `anon` via the PUBLIC default (pure functions; flagged in the evidence, not failing).
