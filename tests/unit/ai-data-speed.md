# Assistant data timings

## Round four

The same scale now lives in `ai-scale.ts`. This pass used one worker. The row checks, the query limits and one audit record per edit passed. The 700 ms read target remains a goal on this shared laptop. The previous full-detail run below is historical.

| Request | Round four ms | Statements | Result |
|---|---:|---:|---|
| One year of attendance | 1,612 | 2 | Totals by learner and batch |
| One year of test results | 1,456 | 3 | Totals by test |
| One year of topics | 536 | 3 | Totals by subject and topic |
| Preview 50 student edits | 104 | 5 | 50 removable lines |
| Confirm 50 student edits | 293 | 16 | 50 changes and audit entries |

Unspecified attendance dates mean the current India month through today. One learner or up to 31 days can still return daily detail. The previous 31-second annual run materialised every learner-day. The new annual time is for the same period with aggregation in PostgreSQL. The synthetic tests have few questions. The populated exam fixture in `ai-data-truth.test.ts` separately compares grouped marks with individual answer reviews.

## Round three baseline

The fixture in `ai-data-speed.test.ts` uses 400 students, 40 tests and 365 days of attendance in a fresh PGlite database. Run `npx vitest run tests/unit/ai-data-speed.test.ts --maxWorkers=1` with DATABASE_URL unset. The suite prints elapsed milliseconds and logged Drizzle statements, limits query counts and checks the saved edits. Timings exclude database setup, the model and rendering.

These are two individual runs on a shared Windows laptop, before and after batching student lookups. Other sessions were active. Compare SQL counts for the change in database work. Wall times varied considerably even when counts stayed the same. The latest run passed 56 checks. Eight of the 57 measurements exceeded the time budget.

| Operation | First ms | Latest ms | First SQL | Latest SQL | Target ms |
|---|---:|---:|---:|---:|---:|
| report student | 467 | **2551** | 34 | 34 | 1500 |
| report teacher | 316 | **1543** | 29 | 29 | 1500 |
| report staff | 156 | 1015 | 12 | 12 | 1500 |
| report parent | 165 | 1222 | 11 | 11 | 1500 |
| filtered/grouped test results | 118 | **737** | 5 | 5 | 700 |
| filtered/grouped attendance | 31 | 104 | 3 | 3 | 700 |
| filtered/grouped fees | 49 | 290 | 4 | 4 | 700 |
| filtered/grouped unseen | 5 | 27 | 1 | 1 | 700 |
| super admin students | 118 | 666 | 2 | 2 | 700 |
| super admin enrolments | 30 | 174 | 1 | 1 | 700 |
| super admin fees | 44 | 179 | 4 | 4 | 700 |
| super admin instalments | 42 | 104 | 4 | 4 | 700 |
| super admin payments | 11 | 65 | 2 | 2 | 700 |
| super admin cash close | 4 | 27 | 1 | 1 | 700 |
| super admin batches | 11 | 88 | 3 | 3 | 700 |
| super admin courses | 6 | 61 | 2 | 2 | 700 |
| super admin enquiries | 4 | 37 | 1 | 1 | 700 |
| super admin parents | 5 | 31 | 1 | 1 | 700 |
| super admin requests | 5 | 25 | 2 | 2 | 700 |
| super admin remarks | 3 | 22 | 1 | 1 | 700 |
| super admin closures | 3 | 4 | 1 | 1 | 700 |
| super admin announcements | 8 | 41 | 1 | 1 | 700 |
| super admin unseen | 3 | 14 | 1 | 1 | 700 |
| super admin contacts | 2 | 13 | 1 | 1 | 700 |
| super admin products | 4 | 40 | 1 | 1 | 700 |
| super admin stock | 2 | 3 | 1 | 1 | 700 |
| super admin orders | 17 | 127 | 10 | 10 | 700 |
| super admin bills | 3 | 15 | 1 | 1 | 700 |
| super admin attendance | 6747 | **31078** | 2 | 2 | 700 |
| super admin batch attendance | 268 | **1864** | 2 | 2 | 700 |
| super admin tests | 44 | 525 | 3 | 3 | 700 |
| super admin test results | 537 | **2894** | 4 | 4 | 700 |
| super admin topics | 632 | **3982** | 5 | 5 | 700 |
| super admin timetable | 5 | 123 | 1 | 1 | 700 |
| super admin classes | 54 | 504 | 3 | 3 | 700 |
| super admin homework | 8 | 46 | 3 | 3 | 700 |
| super admin submissions | 10 | 80 | 2 | 2 | 700 |
| super admin study material | 17 | 150 | 4 | 4 | 700 |
| super admin syllabus | 6 | 64 | 2 | 2 | 700 |
| super admin staff | 13 | 261 | 5 | 5 | 700 |
| super admin teachers | 13 | 102 | 5 | 5 | 700 |
| super admin teacher work | 47 | 347 | 14 | 14 | 700 |
| super admin live classes | 9 | 54 | 3 | 3 | 700 |
| super admin live joins | 7 | 50 | 3 | 3 | 700 |
| student attendance | 22 | 125 | 6 | 6 | 700 |
| student results | 31 | 153 | 7 | 7 | 700 |
| student topics | 24 | 214 | 8 | 8 | 700 |
| student fees | 31 | 93 | 11 | 11 | 700 |
| student homework | 14 | 36 | 5 | 5 | 700 |
| student classes | 33 | 266 | 6 | 6 | 700 |
| student notes | 25 | 272 | 8 | 8 | 700 |
| student notices | 28 | 150 | 6 | 6 | 700 |
| student requests | 20 | 181 | 6 | 6 | 700 |
| preview 1 | 29 | 245 | 6 | 5 | 700 |
| confirm 1 | 47 | 306 | 20 | 19 | 700 |
| preview 50 | 364 | 198 | 104 | 5 | 1500 |
| confirm 50 | 749 | **3897** | 363 | 264 | 1500 |

## Where the time goes

- Full attendance builds roughly 140,000 student-day rows. Two statements cover the scoped batches and the roster, exceptions and transfers. PGlite returns the full result to JavaScript for display, totals and future charts or files. Batch attendance scans the same roster and returns one row per batch-day. A monthly summary aggregates in SQL and took 104 ms. The full detail path remains slow.
- Test results and topics read the submitted attempts, compute ranks within tests and join their questions for available marks. Topic scoring also processes the answers. Even a filtered result needs the comparison group for the rank. The scale fixture adds about 13,000–15,000 attempts, depending on the seeded test count. Its synthetic tests have no question bank, so this understates the work for long papers.
- The student report reads enrolments, attendance, fees, homework, results, topics and follow-up records. The teacher report combines history, marks, feedback and a calendar preview that rolls back any projected lessons. These used 34 and 29 statements respectively, independent of the number of learners in the batch.
- Previewing 50 edits fetches the students together and saves one pending action. Confirm checks the records again and isolates each edit in a savepoint with its own validation, write and audit trail. The 50-line confirmation dropped from 363 to 264 statements and remains sensitive to database latency.
