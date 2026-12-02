# PHASE-E: notification centre

Built 3 Dec 2026 from `docs/ERP-STUDY.md` sections 3.5 and 5 (row E). Numbers at 10,000 students, indexes and plans: `docs/SCALE-E.md`. Phases A, B and D (`docs/PHASE-AB.md`, `docs/PHASE-D.md`) are on `main` but **not deployed or migrated on the live database yet**; this phase is local only too. Read "Deploy order" below before the owner applies anything.

## What shipped

| Item | What it does |
|---|---|
| Events and recipients | Migration 0009 adds `notification_events` (one per published change or announcement) and `notification_recipients`. Publishing a cancel, move, extra class, substitute, room change or undo, and posting an announcement, writes the event and **all** recipient rows **in the same transaction as the change**: if the change is refused or fails, no event exists; if the event cannot be written, the change does not happen. The rows are inserted with `INSERT ... SELECT` (two statements for students and parents, one for teachers), never a loop per student. |
| Who gets a row | **One row per student** on the roster that day (the family-level row, with or without a login), **one per parent link**, **one per teacher**. A move or cancel goes to the batch's active students who had joined by the class date. A substitute notifies both the new and the replaced teacher. An announcement goes to every actively enrolled student of its target (batch, branch or all), their parents, and the teachers of that batch, branch or everyone. The person who made the change gets no row (they know). A database constraint (`UNIQUE NULLS NOT DISTINCT (event, role, user, student)`) makes "exactly one" hold even if the fan-out ran twice. |
| Inbox | `/inbox` for teacher, student and parent (admins send and read "Sent notices"; they have no personal inbox). Newest first, keyset-paged (20 a page, plain Next/First links), a Mark read button per row and Mark all read, all plain form POSTs to `/api/notifications/read`. A parent sees every child's items, labelled with the child's name. The sidebar shows an unread badge for teachers. |
| `/home` | Still zero client JavaScript. The Today's classes heading carries an **"N new" badge** that links to the inbox, a card with a **Mark all read** form, and a **New** badge on every class (today, and the changes over the next 7 days) that has an unopened change for this login. For a parent the count and the badges are for the chosen child. The badges for what the class itself changed (Cancelled, Moved from, Substitute, Room changed, Extra class) already existed from phase B. |
| Staff: Sent notices | `/notifications` lists the notices of the caller's branches (a teacher: their batches) with "N not yet informed". `/notifications/<id>` has three tabs: **Not yet informed** (no WhatsApp sent and nobody in the family opened it in the app), **Opened in the app**, **Sent on WhatsApp**. Every family has a WhatsApp button. |
| WhatsApp, free channel only | No paid API. Pressing the button posts to `/api/notifications/wa`, which records who and when on the family's row, then lands on a small page that opens the `wa.me` chat with the message typed. **A second press for the same family is refused** with "Already messaged by X"; two people pressing together cannot both win (compare-and-set, tested with 12 simultaneous taps on real Postgres). Brothers and sisters on the same notice with the same guardian number are marked by the same press (one message covers them). A family with no valid number never gets the button and is never marked. |
| Isolation | A login only ever reads rows with its own `user_id` (the id comes from the session, never from the form), so no one can read another family's items or mark them read. Staff see an event only in their own branches (a notice for every branch is visible to a branch admin, but only that branch's families are listed or markable); a teacher only for batches they teach; students and parents have no access to the staff pages (routes, queries and the POST endpoint all refuse). |

## Decisions worth knowing

- **Why the WhatsApp press goes through a same-site page.** The site's Content-Security-Policy has `form-action 'self'`, and browsers apply it to the redirect after a form POST too. A direct `303` to `https://wa.me/...` is silently aborted (found in the e2e run, `net::ERR_ABORTED`). So the POST records the send and redirects to `/notifications/<id>/open?student=<id>`, a read-only page that moves on to wa.me by itself (meta refresh) and has a plain link as a fallback. Opening or reloading that page never records or sends anything.
- **"Not yet informed" includes the in-app signal.** A family that opened the notice in the app is not listed as needing a WhatsApp, on the grounds that chasing someone who already read it is wasted effort (ERP-STUDY 3.5, point 8). They stay one click away on the "Opened in the app" tab, and can still be messaged.
- **Student rows exist for students without a login** (and for parents without a login there are none). The student row is where the WhatsApp state lives, so a family with no app access is still on the list. In the demo data and at the scale seed about 60% of students have no login.
- **The announcement fan-out is the "who sees it" rule of `announcementsFor`**, applied up front: an actively enrolled student of the batch, or of the branch, or anyone. A student who enrols later does not receive earlier notices in the inbox (they still appear in the home Notices card, which reads the announcements table live).
- **Undo is an event of its own** (`class_restored`: "Schedule change undone" or "Extra class called off"), so people who saw the first message see the correction. It reuses the reverted change's `exception_id`.
- **No foreign keys on `user_id`, `student_id`, `branch_id`** of `notification_recipients` (a measured trade, see SCALE-E).
- **Version.** Each event stores the class's `version` after the change (phase B's counter), so a later message can be told from an earlier one. Nothing displays it yet.

## Migration 0009 (additive)

New: enums `notification_kind` and `notification_role`, tables `notification_events` and `notification_recipients`, their indexes. Nothing is dropped, renamed or changed; no data is backfilled (past changes have no events; the inbox starts empty). The old code keeps working on a migrated database.

## Deploy order

This extends the order in `docs/PHASE-D.md`. Nothing below has been run against the live database. The owner (or someone with the production connection string) does this, in this order:

1. **Take a backup** (the Backup page, or `pg_dump`). Everything is additive, but it is the live data.
2. **Apply migrations 0006, 0007, 0008 and 0009 before the new code goes live**: `MIGRATE_DATABASE_URL=<non-pooling Supabase URL> npm run db:migrate`. It applies whatever is pending, in order, in one run (0006 phase A: payment idempotency key and indexes; 0007 phase B: occurrence and exception tables; 0008 phase D: attendance tables, the new column and the backfill; **0009 phase E: the notification tables**). Every change is additive, so the old code that is live now keeps working on the migrated database; there is no outage window and no need to deploy in the same minute. Migration 0009 uses `UNIQUE NULLS NOT DISTINCT`, which needs PostgreSQL 15 or newer (Supabase projects are 15+; check `select version()` if the project is old).
3. **Deploy** (`vercel deploy --prod --yes`). The new code needs all four migrations: without 0009 every schedule change and every announcement fails (they write the event), and `/home` fails on the unread query. This is the one phase-E hazard: **do not deploy phase E code without migration 0009.**
4. **Catch up stragglers** for phase D exactly as before (`scripts/backfill-attendance.ts`, only if someone marked attendance with the old code between steps 2 and 3). Phase E needs no catch-up: there is nothing to copy.
5. **Live checks:** the phase D list (`/api/health`; `/attendance`; mark and read back a sheet; `/reports?r=attendance`; a student's `/learn/attendance`), then for phase E: as the owner post an announcement to one batch; sign in as a student of that batch and open `/home` (an "N new" badge, no script tags) and `/inbox` (the notice, Mark read); as the owner open **Sent notices** (the notice, "N not yet informed"), open it, press WhatsApp for one family (the wa.me chat opens with the message typed), press the browser Back and check the family moved to the "Sent on WhatsApp" tab; on `/timetable` cancel and undo one class (phase B) and check the student's inbox has both.
6. **Retention.** Notification rows are never deleted until phase F. At 10,000 students one every-branch notice is about 17,500 rows (6 MB); see "Storage and growth" in `docs/SCALE-E.md`. Until the purge exists, keep every-branch notices rare and look at the table size monthly.

Rollback: redeploy the previous code. The new tables stay (unused, harmless); the old code does not write to them.

## Tests

| Suite | Result |
|---|---|
| Unit, PGlite (`npm test`) | 310 passed, 12 skipped (the real-Postgres ones). New `tests/unit/phase-e.test.ts` (27): one event and exactly one row per student, parent link and teacher; every recipient sees it in their own inbox and nobody else does; the actor is not notified; move, extra, room, substitute (both teachers) and undo; a refused change leaves no event; late joiners, dropped and inactive students are skipped; batch, branch and all-branches announcements and their isolation; unread counts, mark one or all, someone else's ids change nothing, per-child counts; keyset paging with equal timestamps and a tampered cursor; "New" tag lookup; WhatsApp list, record, double-send refusal, sibling marking, concurrent taps, no-number family, paging; cross-branch, teacher-batch, student and parent isolation; duplicate rows refused by the database; cascade delete; route access. |
| Unit with real Postgres 16 (`TEST_PG_URL`, local Docker, removed afterwards) | 322 passed, 0 skipped. New in `pg-concurrency.test.ts`: 6 simultaneous notices each write exactly their rows, 12 simultaneous WhatsApp taps on one family have one winner, 6 simultaneous class cancels write one event each. |
| e2e, local production build, 1 worker | Full run: desktop 68 passed, mobile 11 passed, 15 skipped (screenshot and live-only specs), 0 failed (was 75 passed before this phase: 79 now with the 4 new specs). |
| `tsc --noEmit` | clean |

New `tests/e2e/phasee.spec.ts` (4): admin cancels a class, the student and the parent see the unread badge and the New tag on `/home` with JavaScript off, read it in `/inbox`, mark read by a plain form and the badge goes, the teacher has it; staff open the notice, press WhatsApp (the browser follows to the typed wa.me message, with the network stubbed), the family moves to the Sent tab, a replayed press is refused with who sent it; another branch's admin gets a 404 for the notice and nothing in its list, a student is turned away from the staff pages, undo notifies again; an announcement lands in the batch's student inbox.

## Open items

- **No push, no email** (phase F and later). In-app and WhatsApp-by-hand only. Because nothing pushes, a family only learns of a change when they open the app or someone presses WhatsApp; the staff list is the safety net.
- **No retention yet** (phase F). See Deploy order 6 and SCALE-E.
- **Every-branch notice takes about 0.7 s** at 10,000 students (one transaction). A batch change takes about 50 ms. See SCALE-E for the option to chunk it through the phase F jobs table.
- **Sent notices counts** are computed per page of 20 events (141 ms for the owner at 10,000 students with 20 big notices). A counter column would make it constant; not built.
- **Acknowledgement ("Seen" button) and per-change read receipts for staff** (ERP-STUDY 3.5, point 8) are partly there: opening marks the family seen and the list shows it, but there is no separate Seen tap and no "who has not opened" list for staff beyond the Not yet informed tab. Same-day changes are not ordered first (the event stores `starts_on`, the list sorts by time sent).
- **Closures and bulk changes (phase C)** needed one event for many occurrences. Decided in `docs/PHASE-C.md`: one event per closure, one event per affected batch for a bulk change, tagged with `closure_id` / `bulk_id` (migration 0010); no link table.
- **Admins have no inbox.** If an owner wants to be told when a teacher cancels a class, that is a new recipient role.
- **Teachers and the home page.** Teachers see changes in their inbox; they have no Today card with badges (the teacher "Today" view is `/portal`, not changed here).
- **`/home` badge for a parent with several children** counts the chosen child; Mark all read marks every child's items (the button says "all").
- Phase-D and phase-A open items stand (see `docs/PHASE-D.md`, `docs/PHASE-AB.md`).
