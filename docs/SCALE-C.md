# SCALE-C: closures and bulk changes at 10,000 students

Measured 3 Dec 2026 on a **local** Postgres 16 (Docker container `gc-c-pg`, bound to 127.0.0.1 only, removed afterwards) with the phase A seed (`scripts/seed-scale.ts`: 10,050 students, 245 batches, 13,507 enrolments, 988 weekly slots) plus `scripts/seed-scale-notifications.ts` (a login for 3,997 students, 7,017 parent logins, 7,369 parent links). Migration 0010 was applied to that database by the same `npm run db:migrate` the owner will run. The seed and timing scripts refuse any host except localhost; nothing here touched the live database.

How it was measured: `scripts/scale-timings-c.ts` runs the whole server function behind each screen or change (every query, the transaction, the notice fan-out) through postgres.js with `max_pipeline: 1` (the production setting), warm connection, no network. It **publishes real changes** and undoes them, so it needs a throw-away database (it also adds a "Scale Heavy Teacher": 5 of the largest Geeta batches, 6 days a week, 30 weekly slots, 350 distinct students, no clashes by construction). The live database is Supabase in Mumbai behind the transaction pooler: add a few ms per statement (a bulk change is 17 to 29 statements, a closure 16 to 22).

**Request limit used for judging:** 10 seconds, the default function limit on Vercel's free plan (`vercel.json` sets no `maxDuration`, and Fluid compute, which `vercel.json` enables, allows longer). Target: a 200-class bulk change with its notices well inside that.

## Results

| Action | ms | SQL statements | Result |
|---|---|---|---|
| Generate 28 days, nothing generated yet, no closure | 245 | 1 | 4,072 classes |
| Generate the same 28 days again (everything exists) | 43 | 1 | |
| Generate 28 days where a 7-day all-branch closure applies (born cancelled) | 231 | 1 | 1,018 classes born cancelled |
| Generate 28 days that include the closure, again | 49 | 1 | |
| Closure preview: Geeta, 1 day | 55 | 6 | 88 classes, 3,245 families |
| Closure publish: Geeta, 1 day (cancel, one exception each, one notice) | 294 | 16 | 88 cancelled, 5,647 notice rows |
| Closure undo: Geeta, 1 day | 284 | 16 | 88 restored |
| Closure preview: Geeta, 7 days | 77 | 6 | 367 classes |
| Closure publish: Geeta, 7 days | 366 | 16 | 367 cancelled |
| Closure undo: Geeta, 7 days | 362 | 16 | 367 restored |
| Closure preview: every branch, 7 days | 84 | 8 | 1,018 classes, 9,650 families |
| Closure publish: every branch, 7 days (all families told once) | 1,008 | 22 | 1,018 cancelled, 16,810 notice rows |
| Closure undo: every branch, 7 days | 812 | 22 | 1,018 restored |
| **Bulk move +1 day, heavy teacher, 62 days: preview** (every class and every clash) | 585 | 10 | 265 classes, 5 clashes, 334 families |
| **Bulk move +1 day: apply** (240 classes; 25 left alone: the 5 boundary clashes and the classes that depended on them) | **757** | 29 | 240 changed, 586 notice rows in 5 events |
| **Bulk move +1 day: undo** | 269 | 18 | 240 restored |
| Bulk room change, apply / undo | 337 / 271 | 17 / 16 | 265 classes |
| Bulk teacher swap, apply / undo | 476 / 381 | 18 / 16 | 265 classes |
| Bulk move, one week only (for the statement count) | 191 | 19 | 30 classes |

## Reading the numbers

- **The acceptance case (200+ classes with notice fan-out) is 0.76 s to apply**, 13 times under the 10 s limit, and the undo is 0.27 s. The first preview of a window is slower (585 ms) because it also generates the classes of the dates it checks (about 250 ms for 62 days of every branch); the daily cron (`/api/cron/occurrences`) generates four weeks ahead, so that cost is normally already paid. A second preview of the same window is about 300 ms.
- **It is set-based.** The statement count does not grow with the number of classes: 265 classes took 17 to 29 statements and 30 classes took 19. What scales is rows per statement: classes are written in chunks of 300 (one insert of exceptions and one update of occurrences per chunk), notices in one insert for the events and one each for students, parents and teachers. There is no query per class and none per student.
- **The biggest operation is an every-branch closure for a week**: 1,018 classes cancelled and 16,810 recipient rows (9,650 students, 7,000 parents, the teachers) in 1.0 s, one transaction. That is about the same cost per row as the every-branch announcement in SCALE-E (0.7 s for 17,500 rows). One notice per closure is what keeps it there: one notice per cancelled class would have been 1,018 events and several hundred thousand rows.
- **Notices written:** a Geeta closure is 5,647 rows whether it cancels one class a day or 367 in a week (one row per family, however many classes). The bulk move wrote 586 rows for 240 moved classes: 5 batch events, 338 student rows (the 350 distinct students minus the inactive ones, who are never notified), their parents and the teacher. A family in one batch gets one row for the whole change.
- **The generator got a join** (`left join lateral` on `closures`) for born-cancelled classes. It costs nothing measurable on the hot path: 43 ms for 28 days when everything exists (phase B measured 29 ms on a smaller run of the same dataset; both are one statement that finds nothing to insert), and 231 ms for 28 days of real generation including 1,018 born-cancelled classes with their exceptions, against 245 ms with no closure at all.
- **Where a naive version was slow, and the fix** (found with this script): the first 265-class apply took 2.0 s. About 1 s of it was the clash labels: `dayLabel` built an `Intl` formatter on every call and was called once per pair of classes. It is memoized now (once per date), and the re-checks of an apply with "leave clashes alone" no longer regenerate the dates they check. That took the apply from 2.0 s to 0.76 s.

## Storage

After all the runs above (about 3,300 exceptions written, most then marked reverted): `timetable_exceptions` 3.0 MB. One exception row per affected class (the `before` snapshot included) is about 0.9 KB, so a closure of 1,000 classes is about 1 MB and a long-term year of closures and bulk changes stays in single-digit megabytes. Notice rows are the larger cost (about 0.35 KB each with indexes: 77,700 rows after these runs); the retention purge is phase F (see PHASE-E).

## Limits that keep requests bounded

- A closure covers at most 62 days (one generator window) and a bulk change at most 62 days and 500 classes; beyond that the screen says to split it.
- Context for the clash check is one query per request (a few thousand rows at most); it never loads a table.
- Everything runs under the existing timetable advisory lock, so two big changes queue instead of racing (checked on real Postgres: see `tests/unit/pg-concurrency.test.ts`).
