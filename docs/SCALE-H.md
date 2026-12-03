# SCALE-H: approval inbox and approve action at 10,000 students

Measured 3 Dec 2026 on a **local** Postgres 16 (Docker container `gc-h-pg`, bound to 127.0.0.1 only, `--cpus=2`, removed afterwards) with the phase A seed (`scripts/seed-scale.ts`: 10,050 students over three branches, 245 batches, 13,507 enrolments) plus the phase D attendance seed (`scripts/seed-scale-attendance.ts`: 3,980 sheets for the last four weeks, 17,400 exception rows, 23,400 summary rows). `scripts/scale-timings-h.ts` refuses any host except localhost; nothing here touched the live database.

How it was measured: the script calls the same server functions the pages and the form endpoints call (`listApprovalQueue`, `pendingRequestCount`, `getStaffRequest`, `createLeaveRequest`, `decideRequest`) through postgres.js with `max_pipeline: 1` (the production setting), a warm connection and no network. Each figure is the whole server function, every statement of it. The live database is Supabase in Mumbai behind the transaction pooler, so a decision costs its statement count times the round trip on top (the "SQL statements" column).

Command: `SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55437/gc_scale npx tsx scripts/scale-timings-h.ts`

## The backlog it was measured against

A deliberately heavy inbox: **4,000 requests waiting** (3,000 leave, 800 attendance corrections, 100 certificates, 100 complaints) and 2,000 already decided, 6,000 rows in `service_requests`. Roughly four waiting requests for every ten students; a real centre will have a small fraction of that.

## Reading the inbox

| Page | Rows | Median ms | Max ms |
|---|---|---|---|
| Approval inbox, owner, waiting, first 20 | 20 | 9 | 27 |
| Approval inbox, owner, waiting, a page about 2,000 requests deep (50 rows) | 50 | 8 | 34 |
| Approval inbox, Geeta Nagar branch admin, waiting | 20 | 5 | 6 |
| Approval inbox, a teacher (own four batches), waiting | 20 | 9 | 11 |
| Approval inbox, owner, decided (newest first) | 20 | 11 | 12 |
| Approval inbox, owner, waiting, certificates only | 20 | 5 | 9 |
| Sidebar badge (waiting count, capped at 100), owner | 1 | 3 | 5 |
| Sidebar badge, a teacher | 1 | 7 | 12 |
| One request's page (detail), owner | 1 | 4 | 5 |
| A requester's own list (15 rows) | 15 | 5 | 5 |
| Send a leave request (insert, audit, notify admins and teachers) | 1 | 51 | 107 |

All of these are far below the 300 ms list target of phase A. The waiting list is **keyset-paged on `(created_at, id)`** (oldest first, so nothing waits forever; decided ones newest first), so a page 2,000 requests deep costs the same as page one.

**What the plan looks like** (full EXPLAIN output in the last section): the owner's waiting list walks the partial index `service_requests_pending_idx (created_at, id) where status = 'pending'` in order and joins the 21 students it needs: 0.2 ms of execution, 76 buffers. Before that index existed the same query hash-joined all 4,000 waiting rows with all 10,050 students and sorted them (8.4 ms and 350 buffers, growing with the backlog): fine at this size, wrong at ten times it, so the index is in migration 0013. A branch admin and a teacher use `service_requests_branch_status_idx (branch_id, status, created_at, id)`. A teacher's visibility rule (leave of students enrolled in one of their batches, corrections for one of their batches) is two hashed sub-selects computed once per query: 543 buffers, 2.7 ms.

## Deciding

| Action | Runs | Median ms | p95 ms | Max ms | SQL statements | What it changed |
|---|---|---|---|---|---|---|
| Approve a **31-day leave** (28 days back, 2 ahead) over real sheets: owner | 15 | **81** | 155 | 155 | 17 | e.g. 14 absent marks to medical leave, 24 present or late left alone |
| Approve a 6-day leave (3 back, 2 ahead): branch admin | 15 | 57 | 89 | 89 | 13 | |
| Approve a 6-day leave: a teacher of the batch | 12 | 60 | 83 | 83 | 13 | |
| Approve an attendance correction (one mark, summary rebuilt): owner | 15 | **82** | 130 | 130 | 18 | |
| Issue a fee-paid certificate: owner | 10 | 55 | 70 | 70 | 12 | |
| Issue an attendance certificate: owner | 10 | 52 | 112 | 112 | 12 | |
| Reply to and close a complaint: owner | 10 | 39 | 65 | 65 | 7 | |
| Reject a leave request: owner | 10 | 30 | 37 | 37 | 7 | |

Each approval is **one transaction**: the conditional status update (the guard that makes two deciders into one), the class locks, the sheet and exception changes, the summary rebuild for every touched batch-month, the pre-marks, the audit row, the message event and its one recipient row. After the whole run: 561 pre-mark rows, 109 request events with 133 recipient rows, 109 audit rows.

What it costs on the live database: a leave approval is 13 to 17 statements plus begin and commit, so about 15 round trips. At 30 to 80 ms per round trip through the pooler that is roughly half a second to a second and a quarter, once per decision, by a person pressing a button. That is acceptable; it would not be for a loop over hundreds of requests, which is why there is no "approve all" button.

### What was tuned during the run

- The first version took **359 ms** (median) for the 31-day leave because it took the per-class advisory locks one statement at a time (31 days times two batches is 62 round trips). They now go out as **one** statement in sorted order: 81 ms and 17 statements.
- The first version had no partial index for waiting requests; see the plan above.

## Sending a request

51 ms median (107 max): the insert, the audit row, the event, the admin rows (every admin of the branch plus the owner, one `INSERT ... SELECT`), the teacher rows, and a push job only when VAPID keys are set. The number of rows written does not depend on the number of students, only on the number of approvers.

## Growth

`service_requests` rows are small (no per-student fan-out). At 10,000 students, even if one student in five sent three requests a year, that is 6,000 rows a year, well under 5 MB with its four indexes. Each request writes about 3 to 10 notification recipient rows (admins and teachers on the way in, one on the decision), which the daily retention job of phase F purges with the other notifications. `attendance_premarks` holds one row per student per approved leave day, at most 31 per request; nothing purges them yet (see open items in `PHASE-H.md`).

## EXPLAIN (ANALYZE, BUFFERS)

#### Approval inbox, owner, waiting, first 20

```
Limit (actual rows=21 loops=1)
  Buffers: shared hit=76
  ->  Nested Loop (actual rows=21 loops=1)
        Buffers: shared hit=76
        ->  Index Scan using service_requests_pending_idx on service_requests (actual rows=21 loops=1)
              Buffers: shared hit=22
        ->  Memoize (actual rows=1 loops=21)
              Cache Key: service_requests.student_id
              Hits: 3  Misses: 18  Evictions: 0  Overflows: 0  Memory Usage: 3kB
              ->  Index Scan using students_pkey on students (actual rows=1 loops=18)
                    Index Cond: (id = service_requests.student_id)
Planning Time: 0.645 ms
Execution Time: 0.210 ms
```

#### Approval inbox, a teacher (own batches), waiting

```
Limit (actual rows=21 loops=1)
  Buffers: shared hit=543
  ->  Nested Loop (actual rows=21 loops=1)
        ->  Index Scan Backward using service_requests_branch_status_idx on service_requests (actual rows=21 loops=1)
              Index Cond: ((branch_id = '...0102'::uuid) AND (status = 'pending'::service_request_status))
              Filter: (((kind = 'leave') AND (hashed SubPlan 2)) OR ((kind = 'correction') AND (hashed SubPlan 3)))
              Rows Removed by Filter: 218
              SubPlan 2: Hash Join of enrolments (active) with this teacher's batch_teachers rows (253 students)
              SubPlan 3: Seq Scan on batch_teachers for this teacher (4 batches)
        ->  Index Scan using students_pkey on students (actual rows=21 loops=1)
Planning Time: 0.775 ms
Execution Time: 2.692 ms
```

#### Sidebar badge, owner

```
Aggregate (actual rows=1 loops=1)
  ->  Limit (actual rows=100 loops=1)
        ->  Seq Scan on service_requests (actual rows=100 loops=1)
              Filter: (status = 'pending'::service_request_status)
              Buffers: shared hit=3
Execution Time: 0.054 ms
```

The badge stops counting at 100, so it reads three buffers however long the backlog is.
