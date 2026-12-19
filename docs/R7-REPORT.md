# R7 report: one centre (Namak Factory) and the AI on DeepSeek (OpenCode Go)

Branch `r7` (worktree `gc-r7`), cut from `main` at `c539f6b` (R6). Nothing was deployed, no migration was run against production, no production env was pulled or set. Vercel auto-deploy from git stays off (`vercel.json` `git.deploymentEnabled: false`).

Design notes for task 1 are in `docs/R7-SINGLE-BRANCH.md`; this file is the summary, the deploy order and the risks.

## 1. What changed

### Task 1: single centre

Gaurav sir has one centre, Namak Factory (Kanpur). The multi-branch product surface is gone; the data model keeps `branches` and every `branch_id` column, so no schema is dropped and the `Scope` engine (`src/server/scope.ts`) is untouched.

- **UI**: no branch switcher (`gc_branch` cookie is only cleared at sign-out), no branch pickers on any form (replaced by a hidden id of the one centre), no Branch column/label in lists, reports, CSV exports, audit, AI cards or notices, no "Branches compared" on the owner dashboard (the owner now sees the same sections as the admin). Notices are "Everyone / One course / One batch".
- **`/centre`** replaces `/branches`: the owner edits name, address, phone, receipt prefix and UPI details; admins read them. `/branches` redirects to `/centre`; the create/edit/archive branch pages and actions are deleted. "Branch admin" is shown as **Centre admin** (the `branch_admin` enum value stays in the database).
- **Public admission form** (`/register`): the branch field is gone; the server uses the one active centre.
- **Migration `0021_r7_single_centre`** (see section 2) folds any existing branches into one, named "Namak Factory".
- **Demo seed** (`seed(db)`) now loads one centre. The three-branch world is still available as `seed(db, { multiBranch: true })` / `createTestDb("multi")` and is what the scope/isolation unit tests and the AI eval use.
- **Docs**: README (intro, demo logins, roles, env table), RUNBOOK (centre setup, AI env, `AI_EXTRA_HEADERS`).

### Task 2: AI on DeepSeek via OpenCode Go

- `src/server/ai/provider.ts` and `src/server/ai/agent/llm.ts`: explicit `User-Agent: gaurav-classes/1.0`, and a new optional **`AI_EXTRA_HEADERS`** env var (JSON object). Validated: simple header names only; `Authorization`, `Content-Type`, `Content-Length`, `Host`, `Cookie`, `Transfer-Encoding`, `Connection` are refused; values are 1 to 200 chars with no CR/LF. `{feature}` in a value becomes the AI feature name (so the OpenCode session header is per feature). Values are never logged. Invalid JSON gives a clear "misconfigured" message instead of a silent call. The https-only rule is unchanged (http only for localhost). 3 new unit tests in `tests/unit/ai-sec.test.ts` (33/33 in that file).
- **Prompt rule** (`src/server/ai/agent/prompt-config.json`): DeepSeek calls a lookup tool (`find_students`/`list_batches`) and the writing tool in the same step. The existing security design (the loop refuses a write in any turn that read other people's text) correctly blocked those, which dropped the first full run to 44/56. The new rule tells the model that writing tools resolve student/batch/branch themselves and that a lookup and a write must never share a step. The taint guard itself is unchanged; the eval is unchanged.
- The eval harness is pinned to the three-branch fixture (`scripts/ai-eval/lib.ts`) so the 56 cases stay comparable with the 4 Dec baseline.

## 2. Migration notes (`drizzle/0021_r7_single_centre.sql`)

One `DO $$` block, idempotent, non-destructive, no row is deleted.

- Survivor = oldest live branch (`ORDER BY active DESC, created_at, id`); it is renamed "Namak Factory" and re-activated. Its code and receipt prefix stay (so old receipt numbers and prefixes keep their meaning).
- Every other branch is merged into the survivor and then set `active = false` (the row stays). Every table with a `branch_id` column is re-pointed dynamically (49 tables found on the demo schema).
- Collisions resolved: batch name clash gets " (CODE)" appended; receipt numbers that would collide are offset past the survivor's maximum and the old label is kept in the payment note (`[was KP-00007 at Kalyanpur]`); same-day cash closes and `collections_daily` rows are summed (the removed close is kept in the audit details); `ai_bank_questions` fingerprints get `:CODE`; `ai_switches` and `branch_contacts` keep the survivor's, adopting only missing ones; `user_branches` are re-pointed.
- Each merged branch writes one `audit_log` row (`centre.merge`, details JSON with counts) shown as "Branch merged into the centre".
- The `receipt` counter is raised to the highest receipt number.
- No-op on an empty or single-branch database. Running it twice changes nothing.

**Tested** three ways:
1. `tests/unit/r7-single-centre.test.ts` (9 tests, PGlite, on the three-branch fixture plus extra clashes).
2. `scripts/r7-pg-check.ts` on a **real Postgres 17** (docker `postgres:17`, port 55432, throwaway, stopped afterwards): migrated to 0020, seeded the multi-branch demo data (3 branches, 50 students, 14 payments, 42 instalments, 5 announcements, 11 users), added clashes, applied the real 0021 via the project's migrator (460 ms). All checks PASS: one active branch "Namak Factory"; no branch row deleted; row counts unchanged for 11 key tables; none of the 49 branch-scoped tables points at an archived branch; receipt numbers unique (KP receipts became 8-12, KD 13-14, notes keep the old label); counter = max receipt (14); same-day cash close summed; two `centre.merge` audit rows; second run changes nothing.
3. The built app (production build, `next start`) running on the same demo world through the e2e suite and the manual runs below.

## 3. Test results

| Check | Result |
| --- | --- |
| `tsc --noEmit` | clean |
| `eslint src tests scripts` | 0 errors, 9 warnings (all pre-existing unused-vars in k6.js, brand.tsx, bulk.ts and old tests) |
| Unit (`vitest run`, 32 files) | **668 passed, 18 skipped, 0 failed** (31 files passed, 1 skipped by design). Earlier in the round one full run saw the `r7-single-centre` worker crash under load (PGlite WASM, exit 0x80000003); it passes alone and in the final full run, and `vitest.config.mts` now has `hookTimeout: 60000` |
| e2e (`playwright test`, one worker, production build) | first full run: 162 passed, 8 failed, 110 skipped (intentional skips: screenshot specs, live-DB, push-on, scripted-AI). The 8 were spec updates for the single centre (checkbox on the staff form, receipt prefix GN to NF, tests-CSV header, notice default target, import race, students list paging, a closed cash day, one pre-existing R6 spec). All 8 re-run green. `r4b.spec.ts` (10 tests, needs `E2E_AI=scripted` plus a dead-gateway server) was skipped in that run and passes 10/10 on its own. Net: 282 tests, 0 failing |
| Real Postgres 17 migration check | all PASS (section 2) |

Pre-existing, not R7: `phasef.spec.ts` "Ran 0 jobs" was already wrong after R6 added the keyless `homework_reminders` job (a second "Run jobs now" runs that one job). The assertion now accepts 0 or 1.

Spec changes that encode the new behaviour: tests that proved branch isolation between two admins are rewritten to prove the opposite (both admin logins see the whole centre); tests of the branch switcher, branch pickers, `/branches/new` and the branch comparison were removed or replaced by "no branch UI" assertions. Scope-isolation itself is still unit-tested on the multi-branch fixture.

## 4. AI results

All runs: `npm run ai:eval` with `--skip-gen` (the 56 command/read/clarify/denied/injection cases), `stream:false`, header `x-opencode-session: gaurav-classes-assistant`, via `https://opencode.ai/zen/go/v1`.

| Model | Pass | Median turn | p90 turn | Gateway errors |
| --- | --- | --- | --- | --- |
| `deepseek-v4.1-flash` (first run, no prompt rule) | 44/56 | 4.2 s | 6.5 s | 0 |
| **`deepseek-v4.1-flash` (final)** | **55/56** | **2.6 s** | **5.0 s** | 0 |
| `deepseek-v4-pro` | 54/56 | 5.3 s | 8.3 s | 0 |
| baseline haiku-5-5 (4 Dec, `baseline.json`, 56 cases) | 55/56 | 2.3 s | 4.0 s | n/a |

The 4 Dec "44/46" figures for sonnet-5-5 and haiku-5-5 are the older 46-case result files; `baseline.json` is the 56-case baseline and flash now equals it. The one failure (`read-en-3`: the model asked `list_batches` where the case expects `find_students`) is the same case the baseline misses. v4-pro adds `clar-hi-1` and is twice as slow, so **flash is the production model**. The eval's generator half (`--skip-gen` omitted) was not run; the generator was exercised live instead (below).

**Manual run in a real browser against DeepSeek flash** (`scripts/r7-live.ts`, production build, real OpenCode Go key; the demo seed leaves the assistant and generator switched off, so the script first turns every AI feature on under AI settings, as an owner would). Screenshots in `docs/screenshots/r7/`:

| Feature | Result | Screenshot |
| --- | --- | --- |
| Fee-reminder draft | PASS, 5 s, real model text (not the demo writer) | `ai-fee-reminder-draft.png` |
| MCQ generator | PASS, 18 s, drafts saved | `ai-mcq-generator.png` |
| Test-paper generator (upload a paper, 6 questions) | PASS, 37 s | `ai-test-paper-generator.png` |
| Command agent, read ("who has fee dues pending") | PASS (dues card for Namak Factory) | `ai-agent-read.png` |
| Command agent, write ("record cash 500 from Aarav Demo Sharma") | PASS: preview card first, then Confirm records Rs 500 and receipt 15 | `ai-agent-write-preview.png`, `ai-agent-write-confirmed.png` |

Note: DeepSeek flash spends tokens on reasoning, so a very small `max_tokens` (for example 50) returns empty content. The app uses 1500 to 2500, and no "empty answer" occurred in the eval or the manual run.

**Role screenshots** (`docs/screenshots/r7/<role>-<page>.png`; owner, centre admin, teacher, student, parent): no branch switcher, no branch picker, no branch column. The script also scans each page's text for "branch"-style strings. Remaining hits are demo data, not UI: the seeded staff name "Demo Admin Kalyanpur" and old seeded audit events that name Kalyanpur.

## 5. Production deploy order

Do these in order; the coordinator applies them (nothing here was run).

1. **Back up.** Sign in as the owner, Backup > Download backup (zip with every table as JSON/CSV), keep a copy off the laptop; also take Supabase's own backup/snapshot if the plan has it. Record row counts for `students`, `payments`, `batches`, `users`, and the list of branches (`select code, name, active from branches`).
2. **Merge `r7` to `main`** (or deploy from the `r7` commit). `git push -u origin r7` has been done; merging is the coordinator's call.
3. **Migrate**, from a machine with the production direct URL, with the `r7` code checked out, and nothing else changed:
   `npx tsx --env-file=.env.production.local scripts/migrate.ts` (applies `0021_r7_single_centre` and the earlier pending ones; prints `migrations applied`). Do not run it against production from this worktree without pulling the env deliberately. Rerunning is safe.
4. **Verify the data** before deploying code: exactly one active branch named "Namak Factory"; `select count(*)` for students/payments/batches equals the step-1 numbers; no row of any branch-scoped table points at an inactive branch; `select * from audit_log where action = 'centre.merge'` has one row per merged branch.
5. **Set the production env** (Vercel project > Environment Variables, Production). Names and value formats only:
   - `AI_BASE_URL` = `https://opencode.ai/zen/go/v1`
   - `AI_API_KEY` = the **nilabh OpenCode Go key** (secret; it must not be committed or pasted into docs)
   - `AI_MODEL` = `deepseek-v4.1-flash`
   - `AI_EXTRA_HEADERS` = `{"x-opencode-session":"gaurav-classes-{feature}"}` (JSON on one line, no extra quoting in the Vercel field)
   All four are needed: without `AI_EXTRA_HEADERS` the OpenCode Go endpoint refuses the call.
6. **Deploy**: `vercel deploy --prod` (auto-deploy from git is disabled on purpose).
7. **Verify**:
   - `/api/health` says `"db":"postgres"`.
   - Sign in as the owner: no branch switcher; `/centre` shows Namak Factory with the right UPI ID and receipt prefix (fix them there if they are the old branch's).
   - `/branches` lands on `/centre`.
   - Owner > AI settings: switch on the AI features the centre wants (the migration keeps the surviving branch's existing switches). Then run one of each: fee-reminder draft, MCQ draft, a command-agent read ("who has dues") and a write (preview, Confirm only on a test student, or Cancel).
   - Collect a test cash payment and open the receipt; the number continues after the highest old receipt.
   - `/staff`, `/admissions`, `/students` and `/reports` show the whole centre for both ex-branch admin logins.
   - Student and parent logins still open their pages.

Rollback: restore the step-1 backup into a fresh database with `scripts/restore-backup.ts` (see RUNBOOK section 4) and redeploy the previous commit. The migration only merges ids and archives rows, so keeping the pre-migration backup is the only rollback needed.

## 6. Risks and things to know

- **Receipt numbers change for merged branches**: if the production database has more than one branch with payments, receipts of the non-surviving branches are renumbered after the survivor's highest number; the old label (`[was KP-00007 at Kalyanpur]`) is kept in the payment note, but a printed receipt that a family already holds will not match the system number. If production already has one branch only, this is a no-op.
- **Super admin scope stays `all: true`**: a crafted archived-branch id is not blocked at the scope layer. Archived branches hold no data after the migration, so there is nothing to read or write through them.
- **`branch_admin` enum value and the `branches`/`branch_id` columns stay**: the UI says "Centre admin"; a later cleanup could rename them, but doing it now would be a risky destructive migration for no user benefit. There is no way to create a second branch from the app; `createBranch` remains only in server code used by tests.
- **Archived branches are still listed to nobody**: `listBranches` returns active branches only. The AI switch, contact card and counters of archived branches are inert.
- **Demo data wording**: the demo still has staff named "Demo Admin Kalyanpur" and old audit history that names the three source branches. It is sample data, not production.
- **DeepSeek specifics**: flash reasons before answering, so any future feature that sets a very small `max_tokens` will see empty replies; keep it at 1000 or more. Lookup-then-write in one step is blocked by design (the prompt rule keeps the model out of it; the 56th case stays failing for a model-choice reason, not a safety one). The nilabh OpenCode Go key is a separate quota from the 9Router key; if it is rate-limited the AI screens show the usual offline message and nothing is saved.
- **`AI_EXTRA_HEADERS` misconfiguration** (bad JSON, forbidden header) disables AI with a clear message instead of sending a half-authenticated call.
- **The eval harness uses the three-branch fixture on purpose**, so it can be compared with the 4 Dec baseline; the real app runs on one centre.
- **Unit-suite memory**: running the full suite on a loaded machine can crash a PGlite worker; run it with nothing else heavy open.
