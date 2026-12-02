# PHASE-D: session-level attendance

Built 3 Dec 2026 from `docs/ERP-STUDY.md` sections 3.4 and 5 (row D). Numbers at 10,000 students and EXPLAIN output: `docs/SCALE-D.md`. Phases A and B (`docs/PHASE-AB.md`) are on `main` but **not deployed or migrated on the live database yet**; this phase is local only too. Read "Deploy order" below before the owner applies anything.

## What shipped

| Item | What it does |
|---|---|
| Sheet per class | `attendance_sheets` has one row per timetable occurrence (unique on `occurrence_id`). A cancelled or moved-away class has no sheet: the page says why, saving is refused. A moved class has its sheet on its new date. Two classes of one batch on one day have two sheets; the mark page shows a picker (`?class=`) and, with no class chosen, opens the first one that is not yet marked. A batch with no class on that date (no timetable) gets an **unscheduled** sheet (`occurrence_id` null), counted like any class; this keeps old data and ad-hoc teaching working. |
| Codes | present, absent, late, leave, medical. Tap a name to cycle present, absent, late, present (unchanged, so the 40-student flow is still one tap per absentee); a small menu on a marked row switches it to leave or medical. |
| Exceptions-only | `attendance_exceptions` stores one row per student who was **not** present (`code` is an enum of absent, late, leave, medical; present cannot be stored). The sheet keeps `roster_size`. Test: 40 students, 5 marked gives 5 rows, ten more classes with 2 absentees each give 20 more rows, not 400. At 10k students the seed holds 17,635 exception rows where a row per student per class would be 195,577. |
| Monthly summary | `attendance_monthly` (batch, student, month): countable classes, present, late, absent, leave, medical. `saveSheet` rebuilds it for that batch and month in the same transaction as the sheet, so the two cannot disagree. Test: the table equals a plain-JavaScript recomputation from sheets, exceptions and enrolments after saves, re-saves, a mid-month joiner and an excluded class. |
| Reports and pages | Teacher/admin mark page (class picker, 5 codes), landing page (4 queries for any number of batches, first 40 batches, name search), monthly report (leave and medical columns, says how many classes were cancelled or kept out), Reports > Attendance tab and its CSV (classes, leave, medical columns), student and parent `/learn/attendance` and `/parent/attendance`, and the `/home` attendance card (still zero JavaScript: it renders on the server from the summary table). |

## The percentage rules (one place)

```
countable class  = a class that has a sheet and whose sheet has counts = true
denominator      = the countable classes the student was on the roster for
attended         = present + late + leave + medical
percent          = attended / denominator = (classes - absent) / classes     (1 decimal, null with no classes)
low              = percent < 75
```

- **Cancelled and moved-away classes never count.** They have no sheet, so they cannot enter the denominator, and nothing is stored for them. The monthly page shows how many were left out ("N cancelled or moved this month") so the number is explainable.
- **Leave and medical are excused.** They count as attended, so a day off with a reason never lowers the percentage; only `absent` counts against a student. This is the ERP-STUDY rule ("present plus approved leave/medical"). It is one function, `attendancePercent` in `src/lib/attendance-rules.ts`, and one SQL expression (`LOW_SQL`). A per-branch switch (excused days leave the denominator instead) was not built; if the owner wants it, change those two places.
- **A student only counts the classes since they joined** (`enrolments.joined_on <= sheet date`). Roster = active enrolments of active, undeleted students, the same rule the mark page uses.
- **Extra classes count by default, with a per-occurrence toggle** (the toggle phase B deferred). Decision: an extra class is a real class the students attended, so excluding it by default would hide absences; the owner can switch it off per class when it is optional, a doubt session or a make-up for a few students. The "Add extra class" form has "Attendance percentage: Counts toward attendance % / Does not count (sheet still kept)". It is stored as `timetable_occurrences.counts_for_attendance` and copied to the sheet when it is saved. A class that does not count still gets a sheet (so you keep who came), it just stays out of the summary and every percentage. The mark page shows a notice for such a class. A moved class keeps its original's setting. The setting is chosen when the extra class is created; there is no later edit.

## Rules carried over, unchanged

- Teachers can mark or correct the last 7 days; admins any past date; nobody a future date; a teacher only their own batches; branch admins only their branches.
- A class with a sheet cannot be cancelled, moved, substituted, room-changed or undone (phase B), now checked against the new sheets.
- Saving a sheet again replaces it (exceptions deleted and re-inserted, the summary rebuilt). Concurrent saves of one class queue on a per-class advisory lock (tested on real Postgres: 12 simultaneous saves leave one sheet, one absentee row, and a summary that agrees).

## Migration 0008 (additive)

- New: enum `attendance_code`, tables `attendance_sheets`, `attendance_exceptions`, `attendance_monthly` with their indexes (two partial unique indexes: one per occurrence, and one per batch and date for unscheduled sheets).
- New column `timetable_occurrences.counts_for_attendance boolean not null default true`.
- Nothing is dropped, renamed or changed. `attendance_sessions` and `attendance_marks` stay exactly as they are and stay readable; **nothing writes to them any more**.
- Backfill (the part of the file after `-- BACKFILL`, idempotent): every old (batch, date) session becomes a sheet **with the same id**, attached to the first live class of that batch on that date when one exists (else unscheduled); every non-present mark becomes an exception (present marks are not carried over); classes that have a sheet become `completed`; the monthly summary is rebuilt for every batch and month. Test: old rows in, the new tables equal a recomputation, old rows unchanged, running it twice changes nothing.
- One difference for old months: the summary roster is the batch's **active** enrolments, so a student who has since dropped out no longer appears in an old month's report (they did in the old report because their marks were stored).
- `scripts/backfill-attendance.ts` re-runs the backfill part (see Deploy order).

## Deploy order

Nothing below has been run against the live database. The owner (or someone with the production connection string) does this, in this order:

1. **Take a backup** (the Backup page, or `pg_dump`). Everything is additive, but it is the live data.
2. **Apply migrations 0006, 0007 and 0008 before the new code goes live**: `MIGRATE_DATABASE_URL=<non-pooling Supabase URL> npm run db:migrate`. It applies whatever is pending, in order, in one run (0006 phase A: `payments.idempotency_key` and indexes; 0007 phase B: occurrence and exception tables; 0008 phase D: attendance tables, the new column, the backfill). Because every change is additive, the **old code that is live now keeps working** on the migrated database, so there is no outage window and no need to deploy in the same minute.
3. **Deploy** (`vercel deploy --prod --yes`). The new code needs all three migrations: without 0006 payments fail (the new column), without 0007 the timetable fails, without 0008 every attendance page and the `/home` attendance card fail.
4. **Catch up stragglers.** If anyone marked attendance with the old code after step 2 and before step 3, those sheets exist only in the old tables. Run `MIGRATE_DATABASE_URL=... npx tsx scripts/backfill-attendance.ts` once after the deploy; it copies them forward and rebuilds the summary, and it is safe to run again. (Skip it if nobody marked attendance in that gap.)
5. **Live checks:** `/api/health`; sign in as the owner; `/attendance` lists batches; open a sheet, mark one student absent and one medical, save, open the monthly page and check the numbers; `/reports?r=attendance`; sign in as a student and open `/learn/attendance`; on `/timetable` cancel and undo one demo class (phase B).

Rollback: redeploy the previous code. The old tables are intact and old code reads them, but attendance saved after step 3 lives only in the new tables, so run the data forward again (or accept losing that window) if you roll back for more than a moment. Never edit the old tables by hand after the cut-over.

## Tests

| Suite | Result |
|---|---|
| Unit, PGlite (`npm test`) | 283 passed, 11 skipped (the real-Postgres ones). New `tests/unit/phase-d.test.ts` (15): percentage rule, storage tracks absentees, 40 students under 30 s, summary equals the recomputation, cancelled classes never count, one sheet per class, extra-class toggle, student views, landing-page query count, migration backfill. Seven existing tests were pointed at the new tables. |
| Unit with real Postgres 16 (`TEST_PG_URL`) | 294 passed, 0 skipped (includes the 12-way parallel save of one sheet). |
| e2e, local production build, 1 worker | Full run: 75 passed, 15 skipped (screenshot and live-only specs), 0 failed (was 72 passed before this phase). New `tests/e2e/phased.spec.ts` (3): mark with leave and medical, read back, monthly page columns, student's JavaScript-free page shows "Medical 1"; landing page; the extra-class toggle is on the form. |
| `tsc --noEmit` | clean |

## Open items

- **Reopen workflow.** ERP-STUDY says past occurrences are immutable except through an audited correction. Today teachers can correct the last 7 days and admins any date, and every save is audited (counts, never names). There is no separate "reopen" step with a reason.
- **Extra-class toggle** is set only when the class is created; there is no way to flip it afterwards.
- **Per-branch rule for leave/medical** is a code constant (excused = attended), see above.
- **Summary freshness.** The summary is rebuilt when a sheet is saved. A student who joins, drops or is deactivated after that shows up in (or disappears from) a month only when that batch's month is next rebuilt; reads already hide deactivated students.
- **Unscheduled sheets.** A date with no generated class (no timetable slot, or a date before the batch started) still takes a sheet; it is not tied to an occurrence and so has no class badge on `/home`.
- **Old tables.** `attendance_sessions` and `attendance_marks` are dead weight until a later phase drops them, after the owner confirms the cut-over.
- **Landing page** shows the first 40 batches and a name search (a branch with hundreds of batches would otherwise render hundreds of cards); there is no "next page".
- Phase-A items still open: dues ordering, `listDues` for the AI drafts; phases C, E, F (holidays, notifications) are not built, so an absence sends no message to the family yet.
