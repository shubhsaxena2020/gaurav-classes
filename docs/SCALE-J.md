# SCALE-J: notice fan-out with targeting, student notice list, feedback and syllabus at 10,000 students

Measured 3 Dec 2026 on a **local** Postgres 16 (Docker container `gc-j-pg`, bound to 127.0.0.1 only, `--cpus=2`, removed afterwards) with the phase A seed (`scripts/seed-scale.ts`: 10,050 students over three branches, 245 batches, 13,507 active enrolments), the phase D attendance seed (3,975 saved sheets, 17,159 exceptions) and the phase E logins seed (3,997 student logins, 7,369 parent links). `scripts/scale-timings-j.ts` adds its own phase J data with set-based SQL (**11,520 syllabus units**: 48 per scale batch, about 45% covered; **77,676 feedback rows** on the saved sheets) and refuses any host except localhost. Nothing touched the live database.

Method as in SCALE-E and SCALE-I: each figure is the whole server function, every statement of it, through postgres.js with `max_pipeline: 1` (the production setting), a warm connection and no network; median and p95 of 9 runs (fewer where each run uses up a row). The live database is Supabase in Mumbai behind the pooler, so a page costs its statement count times the round trip on top; every read below is 1 to 3 statements.

Command: `SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55440/gc_scale NODE_OPTIONS=--expose-gc npx tsx scripts/scale-timings-j.ts`

Dataset as the script printed it: `{"students":10050,"batches":245,"sheets":3975,"units":11520,"feedback":77676,"student_logins":3997,"parent_links":7369}.`

## Notice fan-out with targeting

One transaction per notice: the notice, its audit row, the event and every recipient row (set-based `INSERT ... SELECT`), plus the push job. Single runs (each publishes a real notice).

| Notice | Recipient rows | ms |
|---|---|---|
| To the largest batch, everyone | 131 | 71 |
| To one course in one branch, everyone | 1803 | 113 |
| To one course in every branch, everyone | 5338 | 216 |
| To one branch, students only | 3245 | 156 |
| To one branch, parents only | 5624 | 198 |
| To every branch, everyone (10,050 students, parents, teachers) | 16809 | 506 |
| To every branch, teachers only | 64 | 29 |

Reading it: cost follows the rows written (about 30 us a row), not the targeting. A course notice is the batch statement with a join to the batch's course; "parents only" writes the family rows without a user plus the parent rows; "teachers only" touches 64 rows. The worst case, a notice to every student, parent and teacher, is **half a second** for 16,809 rows in one transaction.

## Reads

| Read | Rows | SQL statements | Median ms | p95 ms |
|---|---|---|---|---|
| Student notice list (home: 5 notices, with the login's read receipt) | 5 | 1 | 8 | 10 |
| Parent notice list (home: 5 notices) | 5 | 1 | 8 | 10 |
| Staff notices list, owner (50) + read counts for them | 2 | 2 | 104 | 112 |
| Staff notices list, Geeta admin (50) + read counts | 2 | 2 | 104 | 110 |
| Read counts for the every-branch notice alone (10,050 + parents + teachers rows) | 1 | 2 | 60 | 71 |
| Open one notice (mark this login's row read; also sets the family's seen flag) | 1 | 1 | 7 | 10 |
| Feedback: classes a student can still rate (48 h window) | 10 | 1 | 6 | 8 |
| Teacher's own feedback, 90 days (3039 answers, by batch and subject) | 9 | 2 | 20 | 24 |
| Admin feedback summary, owner, 30 days (by batch + by teacher) | 1 | 2 | 146 | 197 |
| Admin feedback summary, Geeta admin, 30 days | 1 | 2 | 61 | 65 |
| Submit one rating (checks + insert; seeded sheets are inside no window, so the clock is moved to their saving time) | 1 | 3 | 15 | 27 |
| Syllabus overview, owner, page 1 (30 batches with progress) | 30 | 1 | 15 | 18 |
| Syllabus overview, owner, page 6 (keyset) | 30 | 1 | 13 | 15 |
| Syllabus overview, behind plan only, owner, page 1 | 30 | 1 | 16 | 20 |
| Syllabus overview, Geeta admin, page 1 | 30 | 1 | 11 | 12 |
| Syllabus of one batch (48 units grouped by subject) | 1 | 2 | 11 | 21 |
| Student home: syllabus progress of the student's batches | 1 | 1 | 4 | 6 |

- **Student and parent notice list** (the home screen's five notices with the login's own read receipt): **8 ms, one statement**. The announcements table is small; the receipt is a lookup on `notification_recipients_inbox_idx` for this login only. Expired and wrong-audience notices are removed in the same statement.
- **Staff list + read counts** (50 notices): about **104 ms**, nearly all of it the grouped count. With a backlog of every-branch notices the 27 events behind the page hold about 370,000 recipient rows, so the planner scans them (parallel seq scan) instead of the per-event index; the cost is linear in the recipients of the notices on the page, not in total history. One notice alone: 60 ms for its 16,809 rows. If it ever matters, keep two counters on `notification_events` updated by `markRead`; not needed at this size.
- **Opening a notice** (mark this login's row read and set the family's seen flag): 7 ms.
- **Feedback**: what a student can still rate, 6 ms (the student's enrolments, then `attendance_sheets_batch_created_idx`, then the anti-join on the once-per-class constraint); a teacher's own 90-day feedback (3,039 answers) 20 ms; the owner's per-batch and per-teacher summary over 30 days 146 ms (aggregates all 77,676 rows; a branch admin's 61 ms); a rating is 3 statements, 15 ms.
- **Syllabus**: the admin overview 11 to 17 ms for a page of 30 batches, including a deep keyset page and the "behind plan only" filter; one batch's 48 units 11 ms; the student's progress lines 4 ms.

## Reconciliation

For the largest batch the plan reports **22 of 48 units covered (46%)** and an independent `count(*) filter (where covered_at is not null)` on `syllabus_units` returns 22 of 48. The unit tests recount every figure the same way (progress per subject and overall after covering, undoing, removing and moving a unit) and check that read counts equal the rows that have an opened-at.

## Plans worth knowing

The student notice list executes in 0.6 ms (49 buffer hits); the staff read counts are the parallel scan described above; the feedback-due list is an index lookup on the student's enrolments, then `attendance_sheets_batch_created_idx`, then the anti-join on `session_feedback_once_uq`. The script prints every plan with `EXPLAIN (ANALYZE, BUFFERS)`.
