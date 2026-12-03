# Redesign R2: role dashboards

Four dashboards, each answering "what needs me today" at a glance. No deploy was done; nothing here touched production. No new migration (existing indexes and the `collections_daily`, `attendance_monthly` and `test_stats` summary tables are enough). No new dependency (charts are inline SVG).

## What changed
- **Owner** (`/dashboard`, super admin): six count-up tiles (students, collected today and this month, overdue, classes running, waiting), a branch card per branch linking into it (collections, attendance %, active students, overdue), 30-day collections and attendance trend charts, and alerts (low-attendance batches, high dues, attendance not marked yesterday).
- **Branch admin** (`/dashboard`): classes running or cancelled, attendance marked against pending, collections today against month, overdue list (kit `Table`, Collect link and WhatsApp reminder), admissions and requests waiting, unmarked classes, upcoming closures, 14-day collections.
- **Teacher** (`/portal`): today's classes with a one-tap "Mark attendance" (which says what is unmarked), pending work (unmarked attendance, tests, requests), own batches with attendance and syllabus progress (kit `Table`), recent feedback ratings, notices posted with read counts.
- **Student and parent** (`/home`): desktop gets a left rail (tab bar stays on phones). Attendance ring with "you can miss N classes" or "attend N to get back to 75%", 6-month attendance bars, fee balance with next instalment and overdue state, today's classes with On now / Up next / Done, notices (unread first, tags), upcoming tests, latest results, per-subject syllabus progress, quick links, and a child switcher for parents with several children. Rate-your-class forms are capped at three with a "N more" note.
- **Liveliness**: count-ups on StatTiles, staggered entrance (`.stagger`), hover and press states, helpful empty states, `prefers-reduced-motion` switches the animations off.
- **R1 open items**: the branch switcher no longer truncates at 390 px; the dues and batches lists use the kit `Table`.
- Scoped read models are in `src/server/dashboards.ts` (every staff function refuses non-staff roles and filters in SQL); pure maths is in `src/lib/dashboard-math.ts`.

## Streaming
`/dashboard` and `/portal` stream: the page does no queries itself, each section is an async component in its own `Suspense` with a skeleton, and all of a section's queries run in parallel. No route-level `loading.tsx`.

**Deviation:** `/home` stays on the Pages Router with no client JS (R1 decision). It cannot stream per section, so its reads run in one `Promise.all` round, the entrance is CSS only, and tiles there do not count up.

## Timings (local Postgres 16, 2 CPUs, no network)
Dataset: 10,050 students, 245 batches, 36,397 enrolments, 87,468 payments, 171,721 attendance_monthly rows, 4,197 generated classes. Median of 9 runs after a warm-up, postgres.js with `max_pipeline: 1`, 5 connections. `scripts/scale-timings-r2.ts` (local hosts only).

| Section | median ms | max ms |
|---|---|---|
| Owner: key numbers (7 queries) | 90 | 104 |
| Owner: branch cards | 86 | 98 |
| Owner: 30-day trends | 29 | 33 |
| Owner: alerts | 89 | 96 |
| **Owner page, all sections at once** | 165 | 176 |
| Branch admin: key numbers | 38 | 43 |
| Branch admin: today's classes | 8 | 16 |
| Branch admin: overdue list | 59 | 144 |
| Branch admin: waiting and unmarked | 9 | 17 |
| Branch admin: 14-day collections | 4 | 10 |
| **Branch admin page, all sections at once** | 64 | 77 |
| Teacher (9 batches): each section | 6 to 12 | 25 |
| **Teacher page, all sections at once** | 19 | 23 |
| **Student/parent home, 10 reads in one round** | 77 | 170 |

Production adds a few ms per query (Supabase Mumbai behind the pooler). Not measured on the live database. The first call of the day also generates the day's classes (`ensureOccurrences`), memoised per request.

## Scoping
`tests/unit/r2.test.ts` (7 tests): a teacher sees only batches they teach, an empty teacher or student scope returns nothing, a branch admin is limited to their branch while the owner sees all, notices posted are only the caller's own, family reads are bound to the viewer context. E2E also checks a student and a teacher cannot open the admin dashboards.

## Tests
`tests/e2e/r2.spec.ts`: each dashboard renders, parent child switcher (two children), teacher marks attendance and the pending count drops, scoping, phone has no horizontal scroll (five dashboards), switcher label fits at 390 px, reduced motion. `tests/e2e/r2-shots.spec.ts` produces the screenshots with `SHOTS=1`.

## Screenshots
`docs/screenshots/r2/`: owner, branch-admin, teacher, student and parent at 1440 and 390, light and dark (20 files).

## Open items
- The tab bar shows mid-page in the 390 full-page captures: a fixed element in a full-page screenshot, not a layout bug.
- The student home puts three "Rate your classes" forms between notices and nothing else on the left column; it works but is tall. Worth collapsing them into one compact rater later.
- Timings are on local Postgres, not the live database. Nothing deployed.
- The demo seed has no syllabus plan, so the per-subject syllabus card is only exercised by unit data, not shown in the screenshots.
