# BUGHUNT-1

Bug-hunt round on 2 Dec 2026, against the live site (https://gaurav-classes.vercel.app, real Supabase Postgres, Mumbai) and a local production build. Method: code reading, black-box probes with a real browser (Playwright, JavaScript on, off and blocked, 360 px, throttled/failed network), role and URL tampering, the full e2e suite locally and against the live URL, and unit tests on both PGlite and a real Postgres 16.

Every fix has a test that failed before the fix. Unit tests are in `tests/unit/bughunt1.test.ts`, `db-recycle.test.ts`, `session-db-error.test.ts`; browser tests in `tests/e2e/bughunt1.spec.ts` (runs locally, in CI and, where safe, live) and `tests/e2e/bughunt1-live.spec.ts` (live lifecycle with `BH-` data, needs `E2E_LIVE_DB=1`).

## Bugs fixed

| # | Sev | Bug | Repro | Fix commit |
|---|---|---|---|---|
| 1 | High | The 5 s idle pool recycle in `src/db/index.ts` ended the old pool with `timeout: 0`. Under Fluid compute (several requests on one instance) any request that had been running more than 5 s lost its in-flight query (`CONNECTION_ENDED`), and every later query on its `db` handle failed too. | Start `select pg_sleep(1.5)`, mark the instance idle, call `getDb()`: the sleep query is killed (`db-recycle.test.ts`, real Postgres). | `bab5e98` the pool is ended gracefully (running queries and transactions finish), and callers hold a handle that always follows the current pool |
| 2 | High | A cold instance whose first connection attempt failed or stalled silently switched to the throw-away demo database for the rest of its life (KNOWN-RISKS 3), so fees typed into it were lost and users got logged out. | Unreachable `DATABASE_URL` with `NODE_ENV=production`: `getDb()` resolved with demo data. | `35f9cb8` production fails the request and tries again on the next one (`DEMO_FALLBACK=1` restores the old behaviour); the first probe is retried twice; connect timeout 8 s to 5 s |
| 3 | Medium | Seeded demo PDFs (notes, DPPs, student notes) 404ed on the live database: their rows are in Postgres but their bytes lived only in the memory of the process that seeded them. Found by the live e2e run. | Live: sign in as the demo student, open the Algebra notes. | `8c27c4f` any instance rebuilds the seeded PDFs on demand (`src/server/storage/demo-files.ts`, shared with the seed) |
| 4 | Medium | Impossible dates such as 2026-02-31 passed every check (`Date.parse` rolls them into March). Attendance sheet and reports, payment date, cash close and reports went to Postgres and failed with a generic error or a 500 page (`/attendance/<batch>?date=2026-02-31`); test windows and scheduled publishing silently moved to 3 March. | `getSheet(..., "2026-02-31")`; type 31 Feb in a test window. | `7db8766` one strict `isRealDate` / `parseIstLocal` (also rejects hour 25 and year 0000) used by every date input |
| 5 | Medium | Any database error while checking the session (a blip, a slow pooler) was treated as "not signed in", so the user was bounced to the login screen. | `userFromToken` with a failing database returned `null`. | `05f2688` only a bad token means signed out; a database error shows the error page and a retry works |
| 6 | Medium | Student attempt screen: if the final Submit failed (network drop), the button stayed disabled and the auto-submit was blocked for good. Autosave limited the damage, but the student could not retry. | Block the server-action request, press Submit twice (BH-5, e2e). | `c3cf874` a failed submit re-enables Submit while time is left |
| 7 | Medium (security) | Open redirect: after login, `?next=/\evil.com` (or a tab/newline after the first slash) passed the `startsWith("/") && !startsWith("//")` check and browsers read it as `//evil.com`. Same check in the branch-switch and child-switch actions. | `safeBack("/\\evil.com", "/home")` returned the input. | `13e3d17` shared `safePath` refuses a backslash, a second slash and control characters |
| 8 | Medium | No `error.tsx`: an action that refused (for example publishing a test whose window is over, thrown from a plain form) ended on the framework's bare crash screen with no way back. | Teacher: create a test with a window in the past, press Publish (BH-8). | `a533504` branded error page with Try again / Back to home (`error.tsx`, `global-error.tsx`) |
| 9 | Low | A NUL character in a search box or URL (`/students?q=%00`, dues, fee collect, question bank) made Postgres reject the query: 500 page. | `GET /students?q=%00` as owner. | `b0d4593` NUL is stripped before the query |
| 10 | Low | A file over the limit (a 5 MB note, PDF or CSV) was uploaded in full and then ended on the crash screen (the host's 4 MB body limit comes first). | Student notes, choose a 5 MB PDF (BH-9). | `8430156` the form field turns invalid with "larger than 3 MB" before anything is sent |
| 11 | Low | A cash count above the 32-bit paise range (typed up to 9 digits of rupees) overflowed the column: generic error. | `closeCashDay(..., countedPaise: 99_999_999_900)`. | `7db8766` refused with the normal message |
| 12 | Low | Dates shown or named in UTC: a student note uploaded between 00:00 and 05:30 IST showed the previous day; the backup file name used the UTC date. | `todayIST` vs `toISOString()` at 01:00 IST. | `a533504` |
| 13 | Perf | The admissions inbox ran one query per pending request; the session check ran three queries one after another; every function carried the 25 MB demo database. | | `13e3d17` one query; `05f2688` session and user read in parallel, demo database left out of Vercel production builds (function 11.9 MB to 10.4 MB) |

## Checked and not a bug

- **`keepForm` GET leak.** Not reproducible. On the real build, with JavaScript off and with only the JavaScript chunks blocked (pre-hydration), `/staff/new`, `/branches/new`, `/students/new`, `/fees/plans/new` and the login form all post (`method="post"`; React renders a function action without a server reference as an inert `javascript:` action, never a GET), and no typed value or password reached the URL. Verified locally and live; kept as regression test BH-6.
- **Cross-branch and cross-role access.** 54 object URLs of other branches (students, edit pages, batches, content, attendance, ledgers, staff, branches, plans) requested as the Geeta admin, the Geeta teacher, the Geeta student and the Geeta parent: every one 404 or a redirect, no foreign name in any 200. 153 malformed or tampered URLs per role (bad uuids, SQL-looking text, path tricks, 300-character ids) gave no 5xx apart from bug 9. Every server action calls `requirePerm` or the student/parent gate.
- **Double submit.** Three `requestSubmit()` calls on the collect form produced one payment. Money rounding (`parseRupees`, GST, instalment split) and refund and cash-close bounds hold.
- **Empty branch.** A new branch with a new branch admin: 29 staff pages, no error.
- **Back button after sign-out** lands on the login page; authenticated pages are `no-store`.
- **Burst load.** 30 parallel requests to five heavy pages on the live site: all 200, median 405 ms, max 1.2 s. No pooler hang in transactions (payment with row locks, refund, admission approve, enrolment with fee, attendance save, timetable advisory lock) in the live lifecycle test.
- The CI e2e failed once on the write-up commit (collections report CSV vs page total) only because it ran at 00:09 IST: the test built its CSV range from the UTC date, a day behind India's. Test fixed to use the IST day (`2bd0c68`); the app was right.
- Two stalls of a `/login` load (30 s and 60 s) happened while my probe scripts were firing about 100 requests in a few seconds from one address; they did not reproduce in 8 sequential loads and left no error in the Vercel logs. Probably Vercel rate limiting of the probe, not the app. One 10 s student reload after a 20 s gap and one 21 s student sign-in right after a deploy were seen once each and not reproduced (10 samples with gaps from 0 to 60 s were 160 to 430 ms).

## Timings (live, from this laptop in India)

| Step | Before (reported) | After |
|---|---|---|
| Owner: sign in to dashboard, first request after a deploy | 5.3 s | 0.6 to 0.9 s |
| Student: sign in to /home, first request after a deploy | 7.3 s | 2.0 s (the `/home` function is a separate Pages Router lambda, so it has its own cold start) |
| Parent: sign in to /home, first request after a deploy | | 0.7 s |
| Warm reload, any role | | 0.17 to 0.35 s |
| 7 to 60 s idle, then reload (pool recycled) | | 0.2 to 0.43 s, no penalty |

Where the time went. The 5.3 s and 7.3 s were not bcrypt (cost 10, about 60 to 100 ms in pure JS) and not round trips (a warm dashboard is 3 to 5 queries at 2 to 5 ms each in the same region). They were cold starts: a new function instance, plus the first connections through the pooler, plus an 11.9 MB bundle that carried the 25 MB demo database in every function. Cuts that were cheap and safe: demo database out of production bundles, session and user read in parallel, shorter connect timeout with a retry on the first probe. What is left is Vercel Hobby cold-start time for the Pages Router `/home` function; Vercel Pro or a keep-warm ping would be the next step, not code.

## Test counts at the end

| Suite | Result |
|---|---|
| Unit (PGlite), `npm test` | 210 passed, 9 skipped (real-Postgres tests) |
| Unit with real Postgres 16 (`TEST_PG_URL`, includes the race and recycle tests) | 219 passed, 0 skipped |
| e2e local production build (1 worker, demo data) | 67 passed, 15 skipped (screenshot spec, live-only specs), 0 failed |
| e2e against the live URL (1 worker, `E2E_BASE_URL` only) | Final full run: 43 passed, 37 skipped, 2 failed. One failure was an `ERR_CONNECTION_RESET` on `/login` (infrastructure; the axe public-screens test passes on rerun, 3 of 3 axe tests green). The other, "teacher marks a 40-student sheet", writes today's sheet for a seeded demo batch and so cannot run twice on a real database; it is now skipped on deployed URLs. An earlier live run found two real failures (the notes PDF 404, bug 3, and the keep-alive route correctly answering 401 because `CRON_SECRET` is set), both fixed and green on rerun. |
| Live lifecycle with `E2E_LIVE_DB=1` (`bughunt1-live`, BH-6, BH-8, BH-9) | 6 passed |

## Live data this round created

The first live e2e run also ran the 40-student phone attendance test, which saved today's sheet for the seeded demo batch "Class 9 Foundation" (33 present, 5 absent, 2 late); the app has no delete for a sheet, so it stays (a teacher can overwrite it). Everything else the tests created is named `BH-...` and was deactivated, closed, removed or fully refunded afterwards; the app never hard-deletes, so the rows (two admission requests approved, three batches closed, three students deactivated, three Rs 100 payments fully refunded and the audit entries) remain, and the Geeta Nagar receipt counter moved up by three. No cash day was closed, no demo row was edited, nothing was wiped or reseeded, no environment variable was touched. The older stateful specs (`phase10`, `phase23`, `phase45`, `phase67`, `phase89`, `flows`) change seeded demo rows (a demo student sits a test once, cash days close, receipts consume numbers), so they were run locally and in CI only and stay skipped on `*.vercel.app` unless `E2E_LIVE_DB=1` is set on purpose.

## Not fixed / still open

- **R2 uploads** still untested against a live bucket (no R2 account): with a real database and no R2, uploads are refused with a message.
- **No idempotency key on payments.** A stale form reached with the Back button can record the same instalment twice; the over-payment check and the disabled button limit it, but a duplicate-receipt guard needs a migration.
- **`sum(...)::int` in `feeSummary`** (month-to-date on `/fees`) overflows above about Rs 2.1 crore collected in one month across all branches. Not reachable at this size; move to `bigint` before it is.
- **Rate limits are per instance** (KNOWN-RISKS 7), and plain-form actions that throw a refusal (publish an expired test, hide a test with attempts) now land on the friendly error page, but production masks the exact reason; those forms should move to `useActionState` so the message shows inline.
- **No `loading.tsx`.** Adding one makes the shell stream first and turns the `notFound()` 404 and `redirect()` 307 answers into 200s, which would weaken the "other branch's id is a plain 404" guarantee that the tests assert, so it was left out on purpose.
- **Student sign-in after a deploy is 2 s on the first hit** (separate Pages Router lambda cold start).
- **Vercel Hobby** is non-commercial (KNOWN-RISKS 1).
