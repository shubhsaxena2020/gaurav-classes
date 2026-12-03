# Phase J: structured notices, session feedback, syllabus plan

Built 3 Dec 2026 from `docs/ERP-STUDY.md` (module inventory, gap-list items on notices, session feedback and the syllabus plan, and build-phase row J). Phases A to H are live (migrations 0006 to 0013); phase I (0014) is on `main` but not deployed. Phase J is **local only**: nothing here was deployed, no migration ran against any non-localhost database, no Vercel setting was touched. Read "Deploy order" before applying anything. Numbers at 10,000 students: `docs/SCALE-J.md`.

## What shipped

| Item | What it does |
|---|---|
| Notice categories | `general`, `exam`, `fee`, `holiday`, `event` (a filter on the staff page and a badge on the family home). |
| Targeting | **All branches** (owner), **one branch**, **one course** (a programme, in one branch or, for the owner, in every branch) and **one batch**, plus **who it is for**: students, parents, teachers (any combination, at least one). A course notice reaches active students enrolled in any batch of that course and the teachers of those batches. A parents-only notice does not show on, or reach the inbox of, the student's own login (and the other way round). Teachers still post only to their own batches. |
| Pinned and expiry | Pinned notices sort first (admins only, as before). A notice has an optional last day (inclusive, Indian time). After it, the notice drops off the student/parent list, the inbox, the unread badge and the staff list ("Show expired" brings it back). The notice, its recipient rows and its read counts stay. |
| Same machinery as phases E and F | `createAnnouncement` still writes the notice, its audit row and one `notification_events` row with every `notification_recipients` row **in one transaction, set-based** (`notifyAnnouncement`), then queues push. Targeting only changes the audience SQL. When the notice is not for students, the family-level student rows are still written (the WhatsApp "not yet informed" list needs them) but with **no user**, exactly like a student who has no login. |
| Read receipts | The existing `notification_recipients.read_at`. The home screen carries each login's own row for each notice (a plain form "Mark read" posts to the existing `/api/notifications/read`); the inbox's "Mark read" and "Mark all read" are the same rows. Staff see "Opened: students 12 of 40, parents 18 of 52, teachers 2 of 3 (N students have no login)" under every notice, from **one grouped statement for the whole page** (`readCountsFor`). A parent linked to two children in the batch has two rows. |
| Session feedback | After a class's attendance sheet is saved, a student who **attended** (present or late) can give a 1 to 5 rating and an optional comment (300 characters) for **48 hours from when the sheet was first saved** (later corrections do not extend it). Refused with a clear message: after 48 h, absent / leave / medical, a cancelled or moved class, a class of another batch or from before the student joined, a bad rating, and a second time (a unique constraint settles a race). Students rate from a plain form on `/home` ("Rate your classes", up to 20 open classes, scripts not needed) posting to `/api/feedback`. Parents see nothing to rate. |
| Anonymity | `session_feedback.student_id` exists only for the once-per-class constraint. **No function that serves a teacher or an admin selects it.** A teacher sees their own ratings per batch and subject; numbers and comments appear only once **3 students** have answered that batch and subject (below that: the count only), comments carry no time and are ordered by a hash of the row id, not by when they came in. Admins (`/feedback`) see per-batch and per-teacher averages, count and "rated 1-2" for the last 30 days inside their branches, lowest first, with no comment text. The teacher and subject are copied from the class when the rating is made. Ratings are not audit-logged (an audit row names the user). |
| Syllabus plan | `/syllabus`: every batch the caller works with (teachers: their batches; admins: their branches), keyset-paged by name, with progress against plan; "Only batches behind plan"; a batch with no units says "No plan yet". `/syllabus/<batch>`: units grouped by subject with target dates; add, **mark covered** (optionally against one of the batch's last 14 days of classes; not a future class, not another batch's), undo, move the target date, remove. Students and parents see read-only progress per enrolled batch on `/home` ("6 of 10 units covered; the plan expects 70% by today"). |
| The numbers | `percent` = covered / all units. `plannedPercent` = units with target date today or earlier / all units. **Behind** = at least one unit with a target date before today that is not covered (`overdue` counts them). Removed units leave every figure. One function (`progressOf`) computes all of it; tests recount from the raw rows. |
| Permissions | `feedback.view` and `syllabus.manage`: super admin, branch admin, teacher (a teacher only for batches they teach). Nav entries "Class feedback" and "Syllabus plan". |

## Migration 0015 (additive)

`announcement_category` enum; `announcements` + `category` (default general), `programme_id`, `for_students`, `for_parents`, `for_teachers` (default true), `expires_at`; new tables `session_feedback` and `syllabus_units`; indexes `announcements_programme_idx`, `notification_events_announcement_idx` (read counts), `attendance_sheets_batch_created_idx` (the 48 h window). Existing notices keep behaving exactly as before (general, everyone, never expires). No data is rewritten.

## Decisions and limits

- **Expiry hides, it does not delete.** The staff "Sent notices" page (phase E) still lists every event.
- **Read receipts are per login, not per person.** A student without a login cannot open anything; staff see that count separately and use the WhatsApp list for them.
- **Feedback is student-only.** A parent cannot rate (the ERP study's rule is about students who attended).
- **The anonymity is real but not absolute**: a database administrator can join `session_feedback` to students. The app never does, and holds results back below 3 answers.
- Syllabus units are plain text subjects (the same free text the timetable uses), not `subjects` rows.

## Tests

Unit (`tests/unit/phase-j.test.ts`): targeting matrix (all / branch / course / batch, three students in three places), role targeting for student and parent logins and inboxes, course notices for teachers, who may post what, pinned and category, expiry on every list, read counts equal opens by an independent recount, a foreign login cannot open another's row; feedback rules (attended, late, twice, race, 48 h edge, absent / leave / medical, cancelled / moved, other batch, bad ratings, joined later, unscheduled sheet), the teacher view (held below 3, nothing identifying, own classes only) and the admin summaries; syllabus progress reconciliation, overview and family view agreeing, access rules, class linking. E2E (`tests/e2e/phasej.spec.ts`): the student sees only targeted notices and the staff count follows an open, a class is rated once from the script-free home screen, a plan is built and read on `/home`.

## Deploy order

Live has migrations **0006 to 0013** (phases A to H). The next deploy therefore applies **0014 (phase I) and 0015 (phase J)** together, with the phase I backfill scripts. Production is deployed **only by hand** (`vercel deploy --prod`) after the migrations: `vercel.json` has `"git": {"deploymentEnabled": false}` so a push to `main` no longer deploys by itself (an earlier push did, before its migrations existed, and broke the dashboard).

1. **Take a backup** (the Backup page, or `pg_dump`).
2. **Apply migrations 0014 and 0015 before the new code goes live**: `MIGRATE_DATABASE_URL=<non-pooling Supabase URL> npm run db:migrate`. Both are additive, so the code that is live now keeps working until step 4.
3. **Environment variables**: nothing new for J (phase I and F ones as their docs say).
4. **Deploy by hand**: `vercel deploy --prod --yes`. **Do not deploy phase J code without 0015**: the home screen and the announcements page read the new announcement columns and the new tables.
5. **Phase I backfill, right after the deploy**: `npx tsx scripts/backfill-summaries.ts` (see `docs/PHASE-I.md` step 5). Phase J needs no backfill: existing notices are valid as they are, and feedback and syllabus start empty.
6. **Live checks, phase J.**
   1. Post a notice for one batch with category Exam: a student of that batch sees it on `/home` with an "Exam" badge; a student of another batch does not.
   2. Post a parents-only notice for the same batch: the parent's home shows it, the student's does not.
   3. Press "Mark read" on the student's copy: the announcements page shows "students 1 of N".
   4. Give a notice an expiry of today, then (next day) check it is gone from `/home`, the inbox and the default staff list, and back under "Show expired".
   5. Save a class's attendance, then as a present student rate it on `/home`: the class leaves the list, `/feedback` shows the batch. An absent student sees nothing to rate.
   6. On `/syllabus/<batch>` add two units (one past due), mark one covered: the batch shows "Behind by 1" until the other is covered, and the student's `/home` shows "1 of 2 units covered".

## Scripts

`scripts/scale-timings-j.ts` (adds its own phase J seed data and times the notice fan-out, the student notice list, the feedback and syllabus reads; local only, refuses non-localhost).
