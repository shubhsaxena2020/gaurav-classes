# PHASE-I: summary tables and report performance

Built 3 Dec 2026 from `docs/ERP-STUDY.md` sections 4.3, 4.6 and 5 (row I). Phases A to H (`PHASE-AB.md`, `PHASE-D.md`, `PHASE-E.md`, `PHASE-C.md`, `PHASE-F.md`, `PHASE-G.md`, `PHASE-H.md`) are on `main` but **not deployed or migrated on the live database**; this phase is local only too: nothing here was deployed, no migration ran against any non-localhost database, no Vercel setting was touched. Read "Deploy order" before applying anything. Numbers at 10,000 students plus a year of activity: `docs/SCALE-I.md`.

## What shipped

| Item | What it does |
|---|---|
| Daily collections summary | `collections_daily` (migration 0014): one row per **branch, day and payment mode** with receipts (count and paise) and refunds (count and paise); net is received minus refunded. `recordPayment` and `refundPayment` add to it **inside their own transaction** (an upsert that adds, so two payments racing for one row serialise on it), so a payment that is refused or rolled back leaves no trace, and a replayed form (idempotency key) is not counted twice. Receipts are dated by `received_on`, refunds by `refunded_on`, exactly as the old report did. |
| Test aggregates | `test_stats` (migration 0014): one row per test with at least one submitted attempt: attempts, sum of marks, highest, **passed** and the test's total marks (average is sum / attempts). The conditional update that closes an attempt (submit or auto-submit) and the summary upsert are **one transaction**, and only the caller whose update actually closed the attempt counts it, so 15 simultaneous submits count once. **Pass mark: 40% of the test's total marks** (`PASS_PERCENT` in `tests-core.ts`; the app has no per-test pass mark, so there is one rule everywhere; change the constant and run the backfill to restate old tests). |
| Attendance | Nothing new: `attendance_monthly` (phase D) already is the summary, and the report, the CSV and the certificates read it. |
| Dashboard and fees pages | "Collected today", "this month" and the fees page totals read `collections_daily` (`feeSummary`). "Fees outstanding" stays the set-based dues aggregate of phase A (one statement). |
| Reports | **Collections**: day rows from `collections_daily`, totals / by mode / by branch as SQL aggregates over the same rows; the page lists at most 500 day rows and says so (totals always cover the whole range). **Dues**: **most overdue first by default** (toggle to name order), keyset-paged on `(-overdue, name, id)`: the cursor carries the computed overdue amount, so page 5,000 costs what page 1 costs. **Attendance**: unchanged (already summary-based). **Tests (new tab)**: tests that closed in a date range, newest first, keyset-paged on `(ends_at, id)`, with attempts, average / total marks, highest and passed; a per-batch roll-up (first 100 batches) and range totals. |
| Streamed CSV | Collections, dues, attendance and **test results** (one row per submitted attempt, for a date range or one test: `/reports/export?kind=tests&from=&to=` or `&test=<id>`). An export is a *plan*: header, row count, and a generator that reads **1,000 rows at a time with a keyset cursor** and hands each chunk to a **pull-based web stream**, so the next chunk is read from the database only when the client has taken the last one; cancelling the download stops reading. The CSV bytes are identical to the old whole-string export (UTF-8 BOM, CRLF, formula-defusing cells, the Total row for collections and dues), and the audit row (`report.export`, counts only) is written first. |
| `listDues` no longer loads everything for exports and AI | The dues CSV pages through `duesPage` (most overdue first). **AI fee reminders** draft for one bounded page of `MAX_REMINDERS` (50) students, most overdue first (before: every due was loaded and the first 50 kept). `listDues` stays in `fees.ts` only as the plain-JavaScript reference the tests compare the SQL against; nothing in the app calls it. |
| Slow-job path | A report of **more than 100,000 rows**, or any report asked for with **"Prepare in background"** (`&background=1`), is queued as a phase F job (`report_export`, 2 attempts): the job streams the same plan through gzip into `report_exports.data`, the reports page lists it under **Your downloads** (preparing / ready / failed, size, kept-until), and `/reports/export/<id>` downloads it (gunzipped on the fly). Only **the person who asked** can fetch it (anyone else: 404). A person can have **3** waiting at once. Above **2,000,000 rows** the request is refused ("pick a shorter range"). The job re-reads the requester's current access (a deactivated user's export fails and stores nothing). The queue is drained right after the response (`kickDrain`), by the daily cron and by "Run jobs now". |
| Retention | `retention` (phase F) now also deletes `report_exports` older than **3 days** (`RETENTION.reportExportDays`), in chunks like every other rule. The summary tables are **never** purged. |
| Backup | `report_exports` (transient gzip files) is excluded from the backup (`EXCLUDED_TABLES`); `collections_daily` and `test_stats` are included (they equal what the ledger rebuilds). |
| Scripts | `scripts/backfill-summaries.ts` (rebuild both tables from the source rows; idempotent), `scripts/reconcile-summaries.ts` (read-only comparison, exit 1 on any difference), `scripts/seed-scale-year.ts` (a year of simulated payments, attendance and tests on the scale seed, local only), `scripts/scale-timings-i.ts` (timings and heap, local only). |

## How the summaries stay exact

- **In step**: the summary write is the **last** statement of the transaction that writes the payment, refund or attempt. It is an additive upsert, so it is correct whatever order concurrent writers commit in.
- **Rebuild** (`rebuildCollectionsDaily`, `rebuildTestStats`): `LOCK TABLE <summary> IN EXCLUSIVE MODE` (readers keep reading), delete, insert from the source rows. A writer that already did its summary write has committed (the lock waited for it) and is in the scan; one that has not is parked at its summary write until the rebuild commits, its row invisible to the scan, and then adds itself. Nothing is lost or counted twice, and the rebuild cannot deadlock with the writers because it takes one lock and then only reads. Tested on a real Postgres with 60 simultaneous payments, refunds and a rebuild in the middle (`pg-concurrency.test.ts`).
- **Reconcile** (`reconcileSummaries`): full outer join of each summary against its source aggregate, row by row, plus grand totals on both sides. The unit tests assert it is clean after every flow above, that it **notices** a payment inserted behind the app's back, and that the rebuild repairs it.
- **Anything that writes payments, refunds or attempts without `recordPayment` / `refundPayment` / the attempt functions** (a script, a restore, a manual SQL fix) leaves the summaries stale until `scripts/backfill-summaries.ts` runs. `scripts/seed-scale.ts` is such a script; `seed-scale-year.ts` runs the rebuild itself at the end.

## A bug found on the way (fixed)

The real-Postgres race test (a refund and a payment on one enrolment at once) hit **`deadlock detected`**, in code that existed before this phase: `recordPayment` locked the enrolment row, then the branch counter; `refundPayment` locked the counter, then its insert wanted a key-share lock on the enrolment. `refundPayment` now locks the enrolment first, like `recordPayment`. It would have shown up as an occasional "Something went wrong" when a refund and a payment for the same enrolment were saved in the same moment.

## Decisions worth knowing

- **Summary tables, not materialised views**: a refresh recomputes everything and is not incremental; here a payment adds one number to one row.
- **Passed = 40% of total marks** is a choice, flagged on the Tests tab ("At least 40% of the marks").
- **Dues have no summary table.** They are set-based (three grouped sub-selects hash-joined, phase A) and cost about 130 ms at 13,500 active enrolments and 87,000 payments, because the payments are aggregated every time (see `SCALE-I.md`). A per-enrolment balance table is the next step if that ever matters; it is listed under open items rather than built, because it would need every payment, refund, fee change and instalment edit to maintain it.
- **Streaming threshold 100,000 rows**: at the measured 1.4 s for 57,000 rows locally, even 100,000 rows is a few seconds locally; on the live database it is 100 chunks at 30 to 80 ms of round trip each, still inside a serverless request. Above it, a job.
- **The exports are gzip in a table, not object storage**: it needs no new service and no secret; retention keeps the table small (a year of test results is 0.5 MB gzipped).

## Migration 0014 (additive)

New: tables `collections_daily` (PK branch, day, mode; index on day), `test_stats` (PK test, cascade on test delete; indexes on batch and branch) and `report_exports` (id, user, kind, params, filename, status, rows, bytes, error, `data` bytea, created, finished; indexes on user and created). No existing table or column changes, no data is copied by the migration: **the new tables start empty and must be backfilled** (below).

## Deploy order

This extends `docs/PHASE-H.md` (which extends G, F, C, E and D). Nothing below has been run against the live database; the owner (or someone with the production connection string) does it.

1. **Take a backup** (the Backup page, or `pg_dump`). Everything is additive, but it is the live data.
2. **Apply migrations 0006 to 0014 before the new code goes live**: `MIGRATE_DATABASE_URL=<non-pooling Supabase URL> npm run db:migrate` applies whatever is pending, in order (0006 A, 0007 B, 0008 D, 0009 E, 0010 C, 0011 F, 0012 G, 0013 H, **0014 I: `collections_daily`, `test_stats`, `report_exports`**). All additive, so the code that is live now keeps working until step 4 (it simply does not write the new tables).
3. **Environment variables**: nothing new for I. Confirm the phase F ones are as PHASE-F says (`CRON_SECRET` mandatory, because the daily cron drains the queue that builds big exports).
4. **Deploy** (`vercel deploy --prod --yes`). **Do not deploy phase I code without migration 0014**: the dashboard and the fees page read `collections_daily`, every reports page lists `report_exports`, and the nightly retention job deletes from it, so all of them would fail.
5. **Backfill the summary tables, right after the deploy finishes**: `MIGRATE_DATABASE_URL=<non-pooling Supabase URL> npx tsx scripts/backfill-summaries.ts`. It rebuilds `collections_daily` and `test_stats` from every payment, refund and submitted attempt and ends by running the reconcile (exit code 1 if anything still differs). Until it has run, "Collected today", the Collections report and the Tests tab show **zero** (the summaries are empty); it takes a fraction of a second at this size (191 ms and 146 ms locally at 87,000 payments and 57,000 attempts). It is safe to run while people work, and safe to run again whenever you like: payments saved while it runs are counted exactly once. **If anyone recorded payments with the old code between step 2 and step 4**, this step is what picks them up.
6. **Verify**: `MIGRATE_DATABASE_URL=<...> npx tsx scripts/reconcile-summaries.ts` prints both sides of every total and ends with `RECONCILED`. Run it again after a few days of real use; any `MISMATCH` means something wrote payments around the app, and the backfill repairs it.
7. Catch up stragglers for phase D as in PHASE-F step 5 (only if someone marked attendance with the old code in between).
8. **Live checks.** The phase D, E, C, F, G and H lists first. Then phase I:
   1. **Dashboard**: "Collected today" equals today's receipts minus refunds on Fees > Payments. Record a Rs 1 test payment (note "phase I check") and refresh: both numbers rise by Rs 1; refund it and they fall by Rs 1.
   2. **Reports > Collections**: this month's net equals the dashboard and the sum of the Payments list for the month; by mode adds up to the net.
   3. **Reports > Dues**: the first rows are the students with the largest overdue amount (check against **Fees > Dues** with the overdue filter); "Sort by name" gives the old order; "Next page" works.
   4. **Reports > Tests**: pick a month with a finished test: attempts equal the number of students who submitted (open the test's own results page), the average and highest match the results page's, "Passed" is those at 40% or more.
   5. **Download CSV** on each tab: the file starts at once, the Total row of Collections equals the page, the Dues file is in the same order as the page.
   6. **Prepare in background** on Collections for the whole year: the page says it is being prepared; after a minute (or after **System > Run jobs now**) it shows under **Your downloads** with a Download button; the file equals the direct download. Log in as a different admin: the same address gives "Not found". Delete nothing: it is purged after 3 days by the retention job.
   7. **AI fee reminders** (if switched on): the drafts are for the students with the most overdue, never more than 50.
   8. **Audit log**: `Report exported` rows with `kind` and `rows` only; the queued ones also say `queued`.
9. **Rollback**: redeploy the previous code. The three new tables stay (unused, harmless); old code never reads them. If you roll back and keep taking payments, the summaries go stale; run the backfill again before redeploying phase I.

## Tests

See the numbers in the "Tests" table at the end of this file.

New `tests/unit/phase-i.test.ts` (21): a payment and a refund each move the daily row in the same transaction and the summary equals an independent SQL over the ledger (totals, receipts, refunds, the collections report, `feeSummary`); a refused payment and a replayed form leave it untouched; **drift is detected and repaired by the rebuild, and the rebuild is idempotent**; `bumpCollections` adds and never replaces; scope (a branch admin sees only their branch; `limit` truncates rows but not totals); **test_stats**: attempts, sum, highest, passed (the 40% rule at its boundary: 640 of 1,600 passes, 639 does not), a second submit does not count, the rebuild reproduces the incremental numbers exactly, the Tests report pages with a keyset cursor without gaps or repeats, shows the batch roll-up, and a branch admin of another branch sees none of it; **dues**: most overdue first, a 3-row cursor walks every due exactly once and agrees with the plain-JavaScript reference list, ties by name, the overdue amounts add up to `duesSummary`, `pageDues` keeps its 50-row cap and name order, **AI reminder drafts are one bounded page, most overdue first**; **streamed CSV**: chunks of 2 rows produce exactly the same bytes as chunks of 1,000 for all four kinds (header, rows, footer), the web stream hands out the CSV in pieces and stops on cancel, the dues CSV is overdue-first and its Total row equals the dues summary, a branch admin's export holds only their branch, cells that look like formulas are defused, the test-results export has one row per submitted attempt for a range or one test, a bad test id is refused; **the job path**: the threshold, queued then built by a drain, listed for its owner only, readable by nobody else, the gunzipped file equals the direct export byte for byte, audited with counts only, kept 3 days and purged by retention, and a build for a deactivated user fails and stores nothing. `tests/unit/pg-concurrency.test.ts` gains one real-Postgres test: 40 simultaneous payments in two modes, then refunds, more payments **and a rebuild of both summaries running in the middle**: no deadlock, no rejected call, and the reconcile is clean. `tests/e2e/phasei.spec.ts` (4): the dues report order and toggle (page and CSV), the Tests tab and its CSV, a background export queued, built and downloaded (and 404 for another admin), and teachers and students refused. `phase-a.test.ts` was updated for one change in behaviour: rows inserted directly into `payments` are not in the daily summary until it is rebuilt.

## Open items

- **Dues are set-based but not summarised.** Each dues page or total reads every payment (aggregated by enrolment): about 130 ms at 87,000 payments, growing with the ledger. A per-enrolment balance table maintained by payments, refunds and fee changes would make it flat; it is the next thing to build if the dues page or the dashboard ever passes about 500 ms on the live database (a free-tier database is several times slower than this laptop).
- **Attendance has no reconcile.** `attendance_monthly` is rebuilt in the transaction that saves a sheet (phase D) and has `scripts/backfill-attendance.ts`; the new reconcile covers the two phase I tables only.
- **A pass mark is global** (40%), not per test.
- **`test_stats` ignores deleted tests only at read time** (the report filters `deleted_at`); the row stays. It is removed with the test row (cascade) if a test is ever hard-deleted.
- **The summaries are stale after anything that writes around the app** (scripts, restores, hand-written SQL) until the backfill runs. A restore from a phase I backup brings its own summary rows with it; a restore from an older backup needs the backfill.
- **Exports are only as fresh as the moment they were built.** A report asked for in the background at 10:00 is the 10:00 report.
- **The collections report shows at most 500 day rows**; the CSV has them all. There is no day-by-day paging of the table.
- **The Tests tab's batch roll-up shows the first 100 batches** of the range (by branch and name).
- **A 3-wait cap and a 3-day keep are constants**, not settings.
- Phase D, E, F, G and H open items stand.

## Test results

| Suite | Result |
|---|---|
| Unit, PGlite (`npm test`) | 466 passed, 17 skipped (the 17 need real Postgres) |
| Unit with real Postgres 16 (`TEST_PG_URL`, local Docker, removed afterwards) | 483 passed, 0 skipped |
| e2e, local production build, 1 worker | 99 passed, 17 skipped |
| `tsc --noEmit` | clean |
