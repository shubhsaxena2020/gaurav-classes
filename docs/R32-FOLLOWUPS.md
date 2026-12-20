# R32 follow-ups (live app, branch r32-followups, based on 943eeb8)

Sources: Codex reports r31 (r9-int pre-deploy) and r30 (harness-int hint gate). Each finding was checked against 943eeb8 first.

## r31 (r9-int pre-deploy)

| # | Severity | Finding | Verified on 943eeb8 | Result | Commit | Test |
|---|---|---|---|---|---|---|
| 1 | MEDIUM | Password spraying easier: no aggregate IP brake | Yes. Only the account bucket gates; the IP counter is written but never used to slow anything. | Fixed. Once the durable `ip:` counter is saturated, every sign-in from that IP waits for a per-IP slot (750 ms apart, wait capped at 4 s) before any password is checked. Nobody is refused, so a shared centre IP can still sign in (R28 tests unchanged and passing). | 56beafb | tests/unit/r32.test.ts (3 cases: concurrent distinct-identifier guesses spread out; valid sign-in from a saturated IP still succeeds after its turn; unsaturated IP not paced) |
| 2 | LOW | RI-02 pin identifies cluster+db only; a physical clone could pass | Yes. Preflight compares system_identifier/database only. | Fixed (opt-in). New `RELEASE_EXPECTED_PROJECT_REF`: when set, both the runtime and migration URLs must carry that Supabase ref (direct host `db.<ref>.supabase.co` or pooler user `postgres.<ref>`); unreadable ref fails closed. Unset keeps today's behaviour, so set it before using a clone or branch as a target. The re-check on the migration connection itself is not added (route change between check and connect remains theoretical). | 2554cea | r32.test.ts "project-ref pin" (3 cases) |
| 3 | INFO | phasec date change deterministic | n/a | No fix needed | - | - |
| 4 | LOW | Seeded Sunday slot leaves batch label "Mon-Sat" | Yes (seed.ts:153). | Fixed: label now "Mon-Sun, 4:00-7:00 PM". The optional empty-Sunday assertion is not added (no Sunday empty state exists in the seed any more). | 97a5d01 | r32.test.ts "seeded Sunday slot" |
| 5 | INFO | axe wait | n/a | No fix needed | - | - |
| 6 | INFO | no further findings | n/a | - | - | - |

## r30 (harness-int hint gate): MEDIUM findings

main (943eeb8) contains no harness code (no src/server/harness, no scripts/harness-gate, no drizzle 0022-0028 harness packets, no /harness route), so all of these are not applicable here.

| # | Severity | Finding | Result |
|---|---|---|---|
| 3 | MEDIUM | Snapshot exception applies to future journal entries (ledger-check.ts) | Not applicable: harness-only (scripts/harness-gate absent on main) |
| 4 | MEDIUM | Live negative control weakens standalone packet coverage | Not applicable: harness-only |
| 5 | MEDIUM | Legacy red-team test lost its sensitivity check | Not applicable: tests/unit/harness absent on main |
| 6 | MEDIUM | /harness reaches shared app shell before refusing | Not applicable: no /harness route or harness proxy matcher on main |

(r30 BLOCKER 1, HIGH 2 and LOW 7-8 are also harness-int only and were out of scope.)

## Verification

- tsc --noEmit and eslint clean.
- r32.test.ts 7 tests pass; r14.test.ts (incl. the R28 shared-IP cases) passes.
- Full vitest (maxWorkers=2): 42 files; 29 ran, with 13 files killed by out-of-memory worker crashes (WebAssembly/array-buffer allocation, host under memory pressure; not assertion failures). Those 13 files re-run with maxWorkers=1: 13 files, 281 tests, all pass. The one reported failing test (phase10 "PGlite failed to initialize") was one of those crashes and passed on re-run.
- Playwright (desktop, workers=1, production build served by `next start` on port 3232, stopped by PID): flows.spec.ts + phase10.spec.ts, 19 passed, including wrong-password and the sign-in limit test. Dev server could not be used: Turbopack rejects the node_modules junction, so the build used `next build --webpack`.
