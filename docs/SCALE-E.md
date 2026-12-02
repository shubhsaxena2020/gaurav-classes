# SCALE-E: notification centre at 10,000 students

Measured 3 Dec 2026 on a **local** Postgres 16 (Docker container `gc-e-pg`, bound to 127.0.0.1 only, removed afterwards) with the phase A seed (`scripts/seed-scale.ts`: 10,050 students, 245 batches, 13,507 enrolments, 988 weekly slots) plus `scripts/seed-scale-notifications.ts`: a login for 3,997 students (40%), 7,017 parent logins (70% of students, 7,369 parent links, every 20th parent has a second child), and generated classes for the next 14 days. Seed and timing scripts refuse any host except localhost, and nothing here touched the live database.

How it was measured: `scripts/scale-timings-e.ts` runs the whole server function behind each page or change (every query it makes, including the transaction) through postgres.js with `max_pipeline: 1` (the production setting), warm connection, no network. It **publishes real changes** (cancels, an extra class and its undo, announcements) and then reads. The live database is Supabase in Mumbai behind the transaction pooler, so add a few ms per query: a change is one transaction of about 10 statements, the inbox 2 queries, the home badge 1 to 2.

Target: under 300 ms server time for a fan-out of a batch change and for the inbox page.

## Fan-out (the write side)

| Change | Rows written | Median ms | Max ms |
|---|---|---|---|
| Cancel one class of one of the 8 largest batches (about 75 students) | 119 to 131 (event, students, parents, teacher) | 51 | 82 |
| Add an extra class to those batches | same | 59 | 71 |
| Undo that extra class (a second event) | same | 59 | 71 |
| Announcement to the largest batch | about 130 | 37 | 44 |
| Announcement to one branch (a third of the centre: about 3,300 students plus their parents) | about 5,600 | 218 | 268 |
| Announcement to **every branch** (all 10,000 students, about 7,000 parent links, every teacher), 30 runs | about 17,500 | 701 | 821 |

- A class change meets the target with a wide margin (median 51 to 59 ms, max 82 ms), and that figure includes the occurrence update, the audit row, the clash check and the timetable lock, not only the notification rows.
- The branch-wide notice is inside the target. **The every-branch notice is not** (about 0.7 s for 17,500 rows). It is one rare statement by the owner, it is one transaction (all or nothing), and the owner waits on one click. If that becomes a problem, phase F's jobs table can move audiences above a threshold to the drain endpoint; the fan-out code is already idempotent (`ON CONFLICT DO NOTHING`), so a job can run it in chunks.
- Where the time goes for the largest fan-out (`EXPLAIN`, rolled back): 353 ms for 10,000 student rows and 294 ms for 7,000 parent rows, i.e. about 35 to 40 microseconds per row, mostly index maintenance. Foreign keys on `user_id`, `student_id` and `branch_id` were removed from the table: they cost about half of the insert time (956 ms with them, 505 ms without, same statements, measured in a rolled-back transaction). They were redundant, because every row is copied by one `INSERT ... SELECT` from those very tables and users and students are only soft-deleted. Only `event_id` keeps its foreign key (it gives `ON DELETE CASCADE` for the retention purge).
- Batch change plan: the student rows come from one hash join of the batch's enrolments with `students` (8 ms for 78 rows). It scans `students` once; at 50,000 students that would be about 40 ms, which is still fine.

## Pages (the read side)

The student used for the inbox rows had 39 unread items out of about 40 (every notice and class change goes to everyone it concerns).

| Page or action | Rows | Median ms | Max ms |
|---|---|---|---|
| Inbox page 1 (20 rows) with the unread count | 2 queries | 7 | 9 |
| Inbox page 2 (keyset cursor) | 19 | 4 | 6 |
| Inbox page 3 | 20 | 4 | 4 |
| Inbox page 1 of a parent | 20 | 4 | 5 |
| Home screen extra: unread badge (student) | 1 | 2 | 3 |
| Home screen extra: unread badge (parent, one child) + "New" tags on 6 classes | 2 | 16 | 47 |
| Sent notices list, owner (20 newest events with family counts) | 20 | 141 | 154 |
| Sent notices list, Geeta admin | 20 | 82 | 86 |
| Not yet informed, owner, page 1 (30 of 10,050 families) | 30 | 36 | 43 |
| Not yet informed, owner, page 101 (deep keyset page) | 30 | 36 | 38 |
| Not yet informed, Geeta admin, page 1 | 30 | 23 | 30 |
| Event counts for one notice | 1 | 11 | 14 |
| Tap WhatsApp for one family (record sent state, mark brothers and sisters) | 1 | 47 | 62 |
| Mark all read (39 rows) | 1 | 9 | 9 |

The inbox is the page every student and parent opens: 7 ms median. All pages are under the 300 ms target. The one to watch is **Sent notices** for the owner (141 ms): it counts the families of the 20 newest events, which for 20 big notices means reading about 193,000 index entries and a sort that spills to disk (see the plan). It stays bounded (20 events per page), but if owners keep many all-branch notices a counter column on the event (updated by the WhatsApp tap and by mark-read) would make it constant; not built because nothing needs it yet.

## Indexes and plans

Table `notification_recipients` has four indexes, each for one job:

| Index | Serves |
|---|---|
| primary key `(id)` | mark-read by id |
| `notification_recipients_inbox_idx (user_id, created_at desc, id desc)` | the inbox, newest first, keyset-paged; no sort |
| `notification_recipients_unread_idx (user_id) where read_at is null` | the unread badge and the "New" tags; only unread rows are in it |
| `notification_recipients_once_uq (event_id, role, user_id, student_id) NULLS NOT DISTINCT` | exactly one row per student, per (parent, student) and per teacher on an event (a duplicate insert is rejected even with null user or student); its leading `event_id` also serves every per-event query and the cascade |

`notification_events` has `(branch_id, created_at, id)` for the staff list and `(batch_id)` for the teacher filter.

```
Inbox page 1 (20 rows)
Limit (actual rows=21)
  -> Nested Loop Left Join
       -> Nested Loop
            -> Index Scan using notification_recipients_inbox_idx   Index Cond: (user_id = ...)   buffers hit=24
            -> Index Scan using notification_events_pkey (loops=21)
       -> Index Scan using students_pkey (loops=21)
Execution Time: 0.247 ms

Unread badge
Aggregate -> Limit -> Bitmap Heap Scan on notification_recipients r
    -> Bitmap Index Scan on notification_recipients_unread_idx   (39 rows, 3 buffers)
Execution Time: 0.108 ms

Not yet informed, page 1 of 10,050 families
Limit -> Sort (top-N heapsort, 30 kB) -> Nested Loop
    -> Bitmap Heap Scan on notification_recipients (event_id = ... and role = 'student', 9,650 rows, filter wa_sent_at/family_seen_at is null)
         -> Bitmap Index Scan on notification_recipients_once_uq
    -> Index Scan using students_pkey (loops=9650)
Execution Time: 23.8 ms
```

The family list sorts by student name, so it reads every pending family of the event once per page (24 ms at 10,000, the same for page 1 and page 101; a keyset on the sort key is applied after that read). At 100,000 families per event that would be about 250 ms; not a concern for this centre.

## Storage and growth

After the runs (60 events including 30 every-branch notices): **524,555 recipient rows, 183 MB** (68 MB table, 115 MB indexes). That is about 350 bytes a row with its share of the four indexes.

| Item | Per every-branch notice at 10,000 students | Per class change of a 75-student batch |
|---|---|---|
| Rows | about 17,500 | about 125 |
| Size | about 6 MB | about 45 KB |

Row growth at this size is **the** cost of the notification centre: one notice a day to everyone is 17,500 rows a day, 520,000 a month, 183 MB a month, so the free 500 MB database would fill in under three months from notifications alone. Realistically most notices go to a batch or a branch (a batch notice is 130 rows), and a centre this size sends a few every-branch notices a month, which is tens of megabytes a month. Either way **retention must exist before launch at this scale**:

- Recommended retention: keep recipient rows 60 days (ERP-STUDY 4.1 says 30 to 60), keep the `notification_events` rows themselves (about 400 bytes each, one per notice) for the Sent notices history.
- The purge is one statement per event or per age: `delete from notification_recipients where created_at < now() - interval '60 days'` (uses no index today; phase F should add the purge job and, if it runs on a big table, delete by `event_id` using the `once_uq` index, or by `created_at` ranges in chunks of 10,000). `ON DELETE CASCADE` from `notification_events` is there so a whole event can also be dropped in one statement. A unit test covers the cascade.
- Nothing in phase E deletes anything. Until phase F ships, watch the table (`select pg_size_pretty(pg_total_relation_size('notification_recipients'))`) and keep every-branch notices rare.

To reproduce: start a throw-away Postgres 16 on 127.0.0.1, run `MIGRATE_DATABASE_URL=... npm run db:migrate`, then `scripts/seed-scale.ts`, `scripts/seed-scale-notifications.ts` and `scripts/scale-timings-e.ts` with `SCALE_PG_URL` set to it; remove the container afterwards.
