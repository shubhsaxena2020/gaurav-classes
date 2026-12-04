# Redesign R6: the open items from R3

R6 closes the open items listed at the end of `docs/REDESIGN-R3.md`: win photos, a public results page, homework reminders and locking, an .ics calendar download and teacher remark edit.

## Migration (deploy order matters)

One new migration, purely additive (new columns with defaults, one new enum value; nothing is dropped or rewritten):

- `drizzle/0020_r6_wins_photo_homework_lock_remark_edit.sql`
  - `notification_kind` enum: new value `homework_reminder`.
  - `homework`: `lock_after_due` (boolean, default false), `locked_at` (timestamptz, null), `reminded_at` (timestamptz, null).
  - `teacher_remarks`: `edited_at` (timestamptz, null).
  - `wins`: `photo_storage_kind`, `photo_storage_key`, `photo_content_type` (text, default empty = no photo).

**Apply the migration first, then deploy the code.** The old code ignores the new columns, so the migration is safe ahead of the build; the new code reads them on every wins, homework and remarks screen. `ALTER TYPE ... ADD VALUE` runs inside the migration transaction (Postgres 12 and later), and the new value is not used by the migration itself. `src/db/migrations.generated.ts` is regenerated (`npm run build` does it).

## What was built

| # | Feature | Where | Who |
|---|---|---|---|
| 1 | Photo on a win: PNG or JPEG, at most 2 MB, kind sniffed from the bytes, a name that disagrees is refused; stored with `uploadStore` (R2, Supabase Storage, or the demo store) exactly like documents; only metadata in the table | `/wins` form (admins), `/api/wins/[id]/photo` | admins post; families see the photo only where the name is shown |
| 2 | Public results page: no sign-in, server-rendered HTML with no script of its own, paged by a plain link. Lists wins marked "show on the public page" (which already required the family's name consent). Shows the **first name only**, exam, result, branch, year and the photo if any. Never a surname, class, phone or id. Linked from the sign-in page; indexable | `/results` | everyone |
| 3 | Homework: a teacher (or admin) can close and reopen submissions at any time, and can tick "close after the due date" when assigning. A closed homework refuses both "done" and "not done"; the student sees "Closed". Audited (`homework.lock`, `homework.unlock`) | `/homework` | teacher (own homework), admins (their branches) |
| 4 | Homework reminders: on the daily tick (and "Run jobs now") every open homework due today or tomorrow (IST) sends one inbox/push notification to the students of its batch who have not marked it done, and to their parents. Claimed per homework with a conditional UPDATE, so it never repeats. Not shown in "Sent notices" | inbox, daily cron | students, parents |
| 5 | Calendar download: `.ics` for the month on screen and the next two (`months=1..6`), RFC 5545, `Asia/Kolkata` with a VTIMEZONE, classes timed, everything else all-day, cancelled classes kept as `STATUS:CANCELLED`, stable UIDs, lines folded at 75 octets. Needs a signed-in session and is scoped exactly like the calendar | `/calendar`, `/api/calendar/ics` | all roles |
| 6 | Remark edit: the author (a teacher) edits their own remark; admins still read and remove only. The remark shows "edited"; the audit log records `remark.edit` with the lengths before and after, never the text | `/remarks`, `/progress/[studentId]` | the teacher who wrote it |

## Decisions worth knowing

- **Public means "approved".** There is no new approval step: the existing `show_public` flag (admin ticks it, and it is stored only with name consent) is the approval. Photos follow the same flag, so an admin ticking it consents to the photo as well; the form says so.
- **No public subscription URL.** A subscribable calendar feed would have to be reachable without a session, which means a secret URL per family. The download needs the session instead, so a shared link can never leak a timetable. A feed token can be added later if wanted.
- **Auto-lock is computed, not stored.** `lock_after_due` plus the due date decide "closed" on every read, so there is no job that has to run to lock a homework, and the due day itself stays open.
- **Reminders run on the existing daily tick.** On the Hobby plan the cron runs once a day (08:15 IST), so a homework gets its reminder the morning before it is due, or the morning it is due if it was created after that day's tick.
- **Photo bytes are read on the server.** `/api/wins/[id]/photo` fetches the file and streams it with `nosniff` and a locked-down CSP; no storage link reaches the browser.

## Tests

- `tests/unit/r6.test.ts`: 13 tests (photo validation and access matrix, public page data and paging, lock, auto-lock, reminders including idempotence and the daily tick, remark edit permissions and audit, ICS structure, folding, escaping and UIDs).
- `tests/e2e/r6.spec.ts`: five flows (photo upload and the public page, homework lock and reminder, remark edit, .ics download for four roles, axe on the new and changed pages at 1440 and 390).

## Open items

- A subscribable `.ics` feed (needs a per-user secret URL).
- Reminders arrive once a day; a second daily slot would need a paid cron plan or an external pinger on `/api/cron/jobs`.
- Win photos are not cropped or resized; the cards show them as 44 px squares and the public page as 64 px squares (`object-cover`).
- Removing a win keeps its photo file in the store (documents behave the same way).
