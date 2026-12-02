# PHASE-AB: scale lists (A) and occurrences + exceptions (B)

Built 3 Dec 2026 from `docs/ERP-STUDY.md` sections 3 to 5. Numbers at 10,000 students and EXPLAIN output: `docs/SCALE-A.md`.

## Phase A: pagination, search, indexes

| Item | What shipped |
|---|---|
| Shared list helper | `src/server/paging.ts`: opaque keyset cursor on (sort value, id), page size 30 (cap 50), `limit + 1` probe, tampered cursor falls back to page 1, one escaped name/phone search condition, `Pager` component with plain links (works without JavaScript). |
| Lists | Students, a batch's roster (with search), Batches (new search box), Payments, Dues, and the Dues tab of Reports are one page each. The "enrol a student" picker searches instead of loading the whole branch. Totals above lists (outstanding, overdue, receipts, net) are aggregate queries over the whole filter. |
| Dues and totals | Money rules (payments fill instalments oldest first) are also written in SQL, with payments, refunds and due instalments grouped once and hash-joined. `totalDues` (dashboard, /fees) is one aggregate query instead of loading every enrolment. Tests compare the SQL totals with the JS reference (`allocateInstalments`). |
| Indexes (migration 0006) | `pg_trgm` and trigram GIN indexes on student name, phone, guardian phone and batch name; keyset b-tree indexes on students and payments; `refunds(enrolment_id)`; enrolment status indexes. |
| Money bug 1 | `feeSummary` summed `::int` and failed above about Rs 2.1 crore. It now sums as text and returns numbers; the test inserts Rs 3 crore of payments (and the old cast is shown to raise `integer out of range`). |
| Money bug 2 | Payments had no idempotency key. The collect form carries a per-render token, `recordPayment` returns the original receipt for a repeated token (checked under the enrolment lock, before balance rules), a token cannot replay another enrolment's payment, and a partial unique index backs it. The receipt page says "Already recorded". Real-Postgres test: 12 parallel submits, one payment. |

Timings at 10,050 students (local Postgres, whole server function, median): students 6 to 16 ms (page 1, page 150, every search), batch roster 9 ms, batches 13 ms, payments 8 to 9 ms, dues page 64 ms, dues overdue-only 76 ms, dues totals 46 ms, dashboard totals 58 ms, collect-fee search 14 ms. Target was 300 ms.

## Phase B: occurrences + exceptions

| Item | What shipped |
|---|---|
| Tables (migration 0007) | `timetable_occurrences` (unique `(slot_id, date)`, status scheduled / cancelled / rescheduled / extra / completed, source template / exception, version) and `timetable_exceptions` (kind, status, snapshot of the class before, reason code, staff note, who/when, reverted by). |
| Generator | `ensureOccurrences`: one set-based `insert ... select ... on conflict do nothing`, ordered so concurrent runs cannot deadlock. Idempotent (tested, including parallel runs on real Postgres), never touches changed rows, respects batch start/end dates, closed batches and removed slots. Run on demand by every reader and daily by `/api/cron/occurrences` (4 weeks ahead). 28 days for the whole 988-slot dataset: 29 ms. |
| `canPlace` | One clash rule set (`placementClashes` in `timetable.ts`): batch, teacher at any branch, room within the branch, touching times fine. Weekly slots (`findClashes`) and every one-off change use it unchanged (matrix test: 11 cases, same verdict both ways). A weekly slot is also refused if it collides with a one-off class in the next 4 weeks. All under the existing timetable advisory lock. |
| Actions | Cancel (reason required), Move (original marked moved and linked, new class created), Extra class, Substitute teacher (admins), Room change, Undo. Admin UI and teacher UI on `/timetable` (day view with a Change drawer per class, Add extra class, Recent changes with Undo). Teachers: own classes only, no substitutes, undo only their own. |
| Undo | Restores the class as it was. Only the newest change on a class (reverse order), refused if attendance was marked, if the class is in the past, or if the restored class would now clash. |
| Attendance | A cancelled or moved-away class has no sheet (the page says why, saving is refused). A moved class has its sheet on the new date. Saving a sheet marks the class completed; a class with attendance cannot be changed. |
| Students and parents | `/home` (still zero JavaScript, checked with scripts blocked) shows today's classes with badges and a "Schedule changes this week" list: Cancelled (reason), Moved to / from, Extra class, Substitute, Room changed. Parents now see classes too. |
| Audit | Every create and undo writes an audit row (ids and reason code only; the staff note stays on the exception). |

Timings at 10k students: one-day timetable page for the owner 18 ms, student home schedule 10 ms, `canPlace` 10 ms, cancel with lock and audit 30 ms.

## Migrations

- `0006_phase_a_scale` (additive): `create extension pg_trgm`, `payments.idempotency_key` (nullable), indexes.
- `0007_phase_b_occurrences` (additive): 4 enums, 2 new tables, indexes.

Neither drops or renames anything. PGlite (demo and unit-test mode) loads its bundled `pg_trgm` so the same migrations run there.

## Tests

| Suite | Result |
|---|---|
| Unit, PGlite (`npm test`) | 268 passed, 11 skipped (real-Postgres tests). Before this work: 210 passed. New: `phase-a.test.ts` (21), `phase-b.test.ts` (37). |
| Unit with real Postgres 16 (`TEST_PG_URL`) | 279 passed, 0 skipped (includes the new parallel tests: one form token x12, parallel generator, two moves onto one teacher slot, double cancel, undo through postgres.js). |
| e2e, local production build, 1 worker | Final full run: 72 passed, 15 skipped (screenshot and live-only specs), 0 failed (was 67 passed before this work). New specs `phasea.spec.ts` (3) and `phaseb.spec.ts` (2). |
| `tsc --noEmit`, eslint | clean (3 pre-existing style warnings in tests). |

A real bug found by the real-Postgres run only: a raw JS `Date` inside a `sql` template works on PGlite but throws on postgres.js; the undo check now compares timestamps inside the database.

## Not deployed yet

Code is on `main` (commits `9871597`, `44cb987`) but **neither migration was applied to the live Supabase database and nothing was deployed**: the production database URL is not available in this environment (pulling it with `vercel env pull` was refused by the permission system, and no `MIGRATE_DATABASE_URL` / `POSTGRES_URL_NON_POOLING` is set). Deploying the code without the migrations would break payments (new column) and the timetable (new tables), so the order matters: run `npm run db:migrate` against production first, then `vercel deploy --prod --yes`, then the live checks (`/api/health`, owner login, a students search, cancel and undo of one demo class).

## Open items

- Reports for collections still load everything (phase I). The attendance report and the attendance landing page (one query pair per batch) were fixed in phase D (`docs/PHASE-D.md`).
- `listDues` (all rows) remains for the AI reminder drafts and CSV export; at 10k students use the CSV/streaming work in phase I.
- Dues is ordered by student name, not by most overdue; "Overdue only" is a filter.
- No holiday calendar, bulk shift, notifications or web push yet (phases C, E, F). The "attendance counts" toggle for extra classes was built in phase D.
- Form field names on the timetable page that are not the weekly-slot form use prefixes (`move*`, `extra*`, `newRoom`, `coverTeacherId`) so existing tests and forms do not collide.
- The first request after a deploy still pays the Vercel cold start (unchanged from BUGHUNT-1).
