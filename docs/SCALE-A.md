# SCALE-A: lists at 10,000 students

Measured 3 Dec 2026 on a **local** Postgres 16 (Docker container `gc-scale-pg`, removed afterwards), seeded by `scripts/seed-scale.ts`: 10,050 students, 245 batches, 13,507 enrolments, 40,413 instalments, 18,986 payments, 988 weekly slots. Timings come from `scripts/scale-timings.ts`: the whole server function for one page (all of its queries), median and max of 7 runs, warm connection, no network. The live database is Supabase in Mumbai behind the transaction pooler, so add a few ms per query; target was under 300 ms server time per list page, and the slowest page here is 83 ms.

Nothing here was run against the live database. The seed script and the timing script refuse any host except localhost.

How pages stay one page: a keyset cursor `(sort value, id)` (`src/server/paging.ts`), 30 rows per page, hard cap 50, `limit + 1` to know if a next page exists. Totals shown above a list (outstanding dues, receipts, net) are separate aggregate queries over the whole filter. Deep pages cost the same as page 1 (page 150 of students: 6 ms).

## Timings

First generation of 28 days: 29 ms (3953 occurrences in the table afterwards).

| Students, owner, page 1 | 30 | 7 | 10 |
| Students, owner, page 150 (cursor) | 30 | 6 | 13 |
| Students, Geeta admin, page 1 | 30 | 6 | 10 |
| Students, search name "Priya Sharma" | 30 | 7 | 9 |
| Students, search "Sharma" (common) | 30 | 8 | 10 |
| Students, search phone digits "9100004" | 30 | 9 | 10 |
| Students, search 2 letters "pr" | 30 | 14 | 16 |
| Students, search no match "zzzzq" | 0 | 5 | 6 |
| Batch roster, page 1 | 30 | 9 | 12 |
| Batch roster, search "Sharma" | 5 | 8 | 10 |
| Batches, owner, page 1 | 30 | 11 | 16 |
| Batches, search "Maths" | 30 | 13 | 17 |
| Payments, owner, last 30 days, page 1 | 30 | 9 | 13 |
| Payments, all time, page 100 (cursor) | 30 | 8 | 10 |
| Payments, summary (count + net) last 60 days | - | 8 | 11 |
| Dues, owner, page 1 | 30 | 64 | 73 |
| Dues, overdue only, page 1 | 30 | 76 | 83 |
| Dues, search "Sharma" | 30 | 34 | 37 |
| Dues, summary (total, overdue, counts) | - | 46 | 52 |
| Dashboard: totalDues + feeSummary(month) | - | 58 | 78 |
| Collect-fee search "Verma" | 20 | 14 | 16 |
| Occurrences: generate 28 days again (idempotent, nothing to insert) | - | 27 | 29 |
| Timetable page: one day, owner, 200 classes | 80 | 18 | 20 |
| Timetable page: one day, Geeta admin, one batch | 0 | 10 | 13 |
| Student home: today + week of changes, one batch | 5 | 10 | 12 |
| canPlace for a candidate class (all branches, one date) | 0 | 10 | 11 |
| Cancel one class (lock, clash-free write, audit) | - | 30 | 37 |

## EXPLAIN (ANALYZE, BUFFERS)

Index use, as the planner chose it for the page queries above (`students_name_idx`, trigram GIN indexes for search, `payments_date_receipt_idx` for receipts, grouped hash joins for dues).

#### Students, owner, page 1

```
Limit (actual rows=31 loops=1)
  Buffers: shared hit=136
  ->  Nested Loop (actual rows=31 loops=1)
        Join Filter: (branches.id = students.branch_id)
        Rows Removed by Join Filter: 30
        Buffers: shared hit=136
        ->  Index Scan using students_name_idx on students (actual rows=31 loops=1)
              Filter: active
              Rows Removed by Filter: 9
              Buffers: shared hit=42
        ->  Materialize (actual rows=2 loops=31)
              Buffers: shared hit=1
              ->  Seq Scan on branches (actual rows=3 loops=1)
                    Buffers: shared hit=1
        SubPlan 1
          ->  Aggregate (actual rows=1 loops=31)
                Buffers: shared hit=93
                ->  Index Scan using enrolments_student_batch_uq on enrolments e (actual rows=1 loops=31)
                      Index Cond: (student_id = students.id)
                      Filter: (status = 'active'::enrolment_status)
                      Buffers: shared hit=93
Planning:
  Buffers: shared hit=4
Planning Time: 0.451 ms
Execution Time: 0.422 ms
```

#### Students, owner, page 150 (cursor)

```
Limit (actual rows=31 loops=1)
  Buffers: shared hit=134
  ->  Nested Loop (actual rows=31 loops=1)
        Join Filter: (branches.id = students.branch_id)
        Rows Removed by Join Filter: 33
        Buffers: shared hit=134
        ->  Index Scan using students_name_idx on students (actual rows=31 loops=1)
              Index Cond: (ROW(name, id) > ROW('Neha Rathore 5010'::text, '00000000-0000-4000-8000-000000105010'::uuid))
              Filter: active
              Rows Removed by Filter: 6
              Buffers: shared hit=40
        ->  Materialize (actual rows=2 loops=31)
              Buffers: shared hit=1
              ->  Seq Scan on branches (actual rows=3 loops=1)
                    Buffers: shared hit=1
        SubPlan 1
          ->  Aggregate (actual rows=1 loops=31)
                Buffers: shared hit=93
                ->  Index Scan using enrolments_student_batch_uq on enrolments e (actual rows=1 loops=31)
                      Index Cond: (student_id = students.id)
                      Filter: (status = 'active'::enrolment_status)
                      Buffers: shared hit=93
Planning:
  Buffers: shared hit=4
Planning Time: 0.719 ms
Execution Time: 0.383 ms
```

#### Students, Geeta admin, page 1

```
Limit (actual rows=31 loops=1)
  Buffers: shared hit=134
  ->  Nested Loop (actual rows=31 loops=1)
        Buffers: shared hit=134
        ->  Index Scan using students_branch_name_idx on students (actual rows=31 loops=1)
              Index Cond: (branch_id = '00000000-0000-4000-8000-000000000101'::uuid)
              Filter: active
              Rows Removed by Filter: 6
              Buffers: shared hit=39
        ->  Materialize (actual rows=1 loops=31)
              Buffers: shared hit=1
              ->  Seq Scan on branches (actual rows=1 loops=1)
                    Filter: (id = '00000000-0000-4000-8000-000000000101'::uuid)
                    Rows Removed by Filter: 2
                    Buffers: shared hit=1
        SubPlan 1
          ->  Aggregate (actual rows=1 loops=31)
                Buffers: shared hit=94
                ->  Index Scan using enrolments_student_batch_uq on enrolments e (actual rows=1 loops=31)
                      Index Cond: (student_id = students.id)
                      Filter: (status = 'active'::enrolment_status)
                      Buffers: shared hit=94
Planning Time: 0.607 ms
Execution Time: 0.471 ms
```

#### Students, search name "Priya Sharma"

```
Limit (actual rows=31 loops=1)
  Buffers: shared hit=188
  ->  Result (actual rows=31 loops=1)
        Buffers: shared hit=188
        ->  Sort (actual rows=31 loops=1)
              Sort Key: students.name, students.id
              Sort Method: quicksort  Memory: 34kB
              Buffers: shared hit=95
              ->  Nested Loop (actual rows=36 loops=1)
                    Join Filter: (branches.id = students.branch_id)
                    Rows Removed by Join Filter: 36
                    Buffers: shared hit=95
                    ->  Bitmap Heap Scan on students (actual rows=36 loops=1)
                          Recheck Cond: (name ~~* '%Priya Sharma%'::text)
                          Filter: ((deleted_at IS NULL) AND active)
                          Heap Blocks: exact=36
                          Buffers: shared hit=59
                          ->  Bitmap Index Scan on students_name_trgm_idx (actual rows=36 loops=1)
                                Index Cond: (name ~~* '%Priya Sharma%'::text)
                                Buffers: shared hit=23
                    ->  Seq Scan on branches (actual rows=2 loops=36)
                          Buffers: shared hit=36
        SubPlan 1
          ->  Aggregate (actual rows=1 loops=31)
                Buffers: shared hit=93
                ->  Index Scan using enrolments_student_batch_uq on enrolments e (actual rows=1 loops=31)
                      Index Cond: (student_id = students.id)
                      Filter: (status = 'active'::enrolment_status)
                      Buffers: shared hit=93
Planning:
  Buffers: shared hit=5
Planning Time: 0.548 ms
Execution Time: 0.942 ms
```

#### Students, search "Sharma" (common)

```
Limit (actual rows=31 loops=1)
  Buffers: shared hit=891
  ->  Nested Loop (actual rows=31 loops=1)
        Join Filter: (branches.id = students.branch_id)
        Rows Removed by Join Filter: 29
        Buffers: shared hit=891
        ->  Index Scan using students_name_idx on students (actual rows=31 loops=1)
              Filter: (active AND (name ~~* '%Sharma%'::text))
              Rows Removed by Filter: 756
              Buffers: shared hit=795
        ->  Materialize (actual rows=2 loops=31)
              Buffers: shared hit=1
              ->  Seq Scan on branches (actual rows=3 loops=1)
                    Buffers: shared hit=1
        SubPlan 1
          ->  Aggregate (actual rows=1 loops=31)
                Buffers: shared hit=95
                ->  Index Scan using enrolments_student_batch_uq on enrolments e (actual rows=1 loops=31)
                      Index Cond: (student_id = students.id)
                      Filter: (status = 'active'::enrolment_status)
                      Buffers: shared hit=95
Planning:
  Buffers: shared hit=5
Planning Time: 0.599 ms
Execution Time: 1.584 ms
```

#### Students, search phone digits "9100004"

```
Limit (actual rows=31 loops=1)
  Buffers: shared hit=472
  ->  Nested Loop (actual rows=31 loops=1)
        Join Filter: (branches.id = students.branch_id)
        Rows Removed by Join Filter: 31
        Buffers: shared hit=472
        ->  Index Scan using students_name_idx on students (actual rows=31 loops=1)
              Filter: (active AND ((name ~~* '%9100004%'::text) OR (phone ~~* '%9100004%'::text) OR (guardian_phone ~~* '%9100004%'::text)))
              Rows Removed by Filter: 342
              Buffers: shared hit=378
        ->  Materialize (actual rows=2 loops=31)
              Buffers: shared hit=1
              ->  Seq Scan on branches (actual rows=3 loops=1)
                    Buffers: shared hit=1
        SubPlan 1
          ->  Aggregate (actual rows=1 loops=31)
                Buffers: shared hit=93
                ->  Index Scan using enrolments_student_batch_uq on enrolments e (actual rows=1 loops=31)
                      Index Cond: (student_id = students.id)
                      Filter: (status = 'active'::enrolment_status)
                      Buffers: shared hit=93
Planning:
  Buffers: shared hit=7
Planning Time: 0.718 ms
Execution Time: 1.325 ms
```

#### Students, search no match "zzzzq"

```
Limit (actual rows=0 loops=1)
  Buffers: shared hit=5
  ->  Result (actual rows=0 loops=1)
        Buffers: shared hit=5
        ->  Sort (actual rows=0 loops=1)
              Sort Key: students.name, students.id
              Sort Method: quicksort  Memory: 25kB
              Buffers: shared hit=5
              ->  Nested Loop (actual rows=0 loops=1)
                    Join Filter: (branches.id = students.branch_id)
                    Buffers: shared hit=5
                    ->  Bitmap Heap Scan on students (actual rows=0 loops=1)
                          Recheck Cond: (name ~~* '%zzzzq%'::text)
                          Filter: ((deleted_at IS NULL) AND active)
                          Buffers: shared hit=5
                          ->  Bitmap Index Scan on students_name_trgm_idx (actual rows=0 loops=1)
                                Index Cond: (name ~~* '%zzzzq%'::text)
                                Buffers: shared hit=5
                    ->  Seq Scan on branches (never executed)
        SubPlan 1
          ->  Aggregate (never executed)
                ->  Index Scan using enrolments_student_batch_uq on enrolments e (never executed)
                      Index Cond: (student_id = students.id)
                      Filter: (status = 'active'::enrolment_status)
Planning:
  Buffers: shared hit=5
Planning Time: 0.433 ms
Execution Time: 0.066 ms
```

#### Batch roster, page 1

```
Limit (actual rows=31 loops=1)
  Buffers: shared hit=273
  ->  Sort (actual rows=31 loops=1)
        Sort Key: students.name, enrolments.id
        Sort Method: top-N heapsort  Memory: 38kB
        Buffers: shared hit=273
        ->  Nested Loop (actual rows=73 loops=1)
              Buffers: shared hit=273
              ->  Nested Loop (actual rows=73 loops=1)
                    Buffers: shared hit=271
                    ->  Nested Loop (actual rows=1 loops=1)
                          Join Filter: (programmes.id = batches.programme_id)
                          Rows Removed by Join Filter: 3
                          Buffers: shared hit=6
                          ->  Seq Scan on batches (actual rows=1 loops=1)
                                Filter: (id = '00000000-0000-4000-8000-000000010007'::uuid)
                                Rows Removed by Filter: 244
                                Buffers: shared hit=5
                          ->  Seq Scan on programmes (actual rows=4 loops=1)
                                Buffers: shared hit=1
                    ->  Hash Join (actual rows=73 loops=1)
                          Hash Cond: (students.id = enrolments.student_id)
                          Buffers: shared hit=265
                          ->  Seq Scan on students (actual rows=10050 loops=1)
                                Buffers: shared hit=200
                          ->  Hash (actual rows=73 loops=1)
                                Buckets: 1024  Batches: 1  Memory Usage: 19kB
                                Buffers: shared hit=65
                                ->  Bitmap Heap Scan on enrolments (actual rows=73 loops=1)
                                      Recheck Cond: (batch_id = '00000000-0000-4000-8000-000000010007'::uuid)
                                      Heap Blocks: exact=63
                                      Buffers: shared hit=65
                                      ->  Bitmap Index Scan on enrolments_batch_status_idx (actual rows=73 loops=1)
                                            Index Cond: (batch_id = '00000000-0000-4000-8000-000000010007'::uuid)
                                            Buffers: shared hit=2
              ->  Memoize (actual rows=1 loops=73)
                    Cache Key: enrolments.branch_id
                    Cache Mode: logical
                    Hits: 72  Misses: 1  Evictions: 0  Overflows: 0  Memory Usage: 1kB
                    Buffers: shared hit=2
                    ->  Index Scan using branches_pkey on branches (actual rows=1 loops=1)
                          Index Cond: (id = enrolments.branch_id)
                          Buffers: shared hit=2
Planning:
  Buffers: shared hit=20
Planning Time: 0.822 ms
Execution Time: 1.998 ms
```

#### Batches, owner, page 1

```
Limit (actual rows=31 loops=1)
  Buffers: shared hit=70
  ->  Result (actual rows=31 loops=1)
        Buffers: shared hit=70
        ->  Sort (actual rows=31 loops=1)
              Sort Key: branches.name, batches.name, batches.id
              Sort Method: top-N heapsort  Memory: 37kB
              Buffers: shared hit=7
              ->  Hash Join (actual rows=245 loops=1)
                    Hash Cond: (batches.programme_id = programmes.id)
                    Buffers: shared hit=7
                    ->  Hash Join (actual rows=245 loops=1)
                          Hash Cond: (batches.branch_id = branches.id)
                          Buffers: shared hit=6
                          ->  Seq Scan on batches (actual rows=245 loops=1)
                                Filter: (deleted_at IS NULL)
                                Buffers: shared hit=5
                          ->  Hash (actual rows=3 loops=1)
                                Buckets: 1024  Batches: 1  Memory Usage: 9kB
                                Buffers: shared hit=1
                                ->  Seq Scan on branches (actual rows=3 loops=1)
                                      Buffers: shared hit=1
                    ->  Hash (actual rows=4 loops=1)
                          Buckets: 1024  Batches: 1  Memory Usage: 9kB
                          Buffers: shared hit=1
                          ->  Seq Scan on programmes (actual rows=4 loops=1)
                                Buffers: shared hit=1
        SubPlan 1
          ->  Aggregate (actual rows=1 loops=31)
                Buffers: shared hit=63
                ->  Index Only Scan using enrolments_batch_status_idx on enrolments e (actual rows=55 loops=31)
                      Index Cond: ((batch_id = batches.id) AND (status = 'active'::enrolment_status))
                      Heap Fetches: 0
                      Buffers: shared hit=63
Planning:
  Buffers: shared hit=8
Planning Time: 0.634 ms
Execution Time: 1.163 ms
```

#### Payments, owner, last 30 days, page 1

```
Limit (actual rows=31 loops=1)
  Buffers: shared hit=310
  ->  Nested Loop (actual rows=31 loops=1)
        Buffers: shared hit=310
        ->  Nested Loop (actual rows=31 loops=1)
              Buffers: shared hit=193
              ->  Nested Loop (actual rows=31 loops=1)
                    Buffers: shared hit=100
                    ->  Nested Loop (actual rows=31 loops=1)
                          Join Filter: (branches.id = payments.branch_id)
                          Rows Removed by Join Filter: 3
                          Buffers: shared hit=7
                          ->  Index Scan Backward using payments_date_receipt_idx on payments (actual rows=31 loops=1)
                                Index Cond: ((received_on >= '2026-11-02'::date) AND (received_on <= '2026-12-03'::date))
                                Buffers: shared hit=6
                          ->  Materialize (actual rows=1 loops=31)
                                Buffers: shared hit=1
                                ->  Seq Scan on branches (actual rows=3 loops=1)
                                      Buffers: shared hit=1
                    ->  Memoize (actual rows=1 loops=31)
                          Cache Key: payments.student_id
                          Cache Mode: logical
                          Hits: 0  Misses: 31  Evictions: 0  Overflows: 0  Memory Usage: 5kB
                          Buffers: shared hit=93
                          ->  Index Scan using students_pkey on students (actual rows=1 loops=31)
                                Index Cond: (id = payments.student_id)
                                Buffers: shared hit=93
              ->  Memoize (actual rows=1 loops=31)
                    Cache Key: payments.enrolment_id
                    Cache Mode: logical
                    Hits: 0  Misses: 31  Evictions: 0  Overflows: 0  Memory Usage: 5kB
                    Buffers: shared hit=93
                    ->  Index Scan using enrolments_pkey on enrolments (actual rows=1 loops=31)
                          Index Cond: (id = payments.enrolment_id)
                          Buffers: shared hit=93
        ->  Memoize (actual rows=1 loops=31)
              Cache Key: enrolments.batch_id
              Cache Mode: logical
              Hits: 4  Misses: 27  Evictions: 0  Overflows: 0  Memory Usage: 4kB
              Buffers: shared hit=54
              ->  Index Scan using batches_pkey on batches (actual rows=1 loops=27)
                    Index Cond: (id = enrolments.batch_id)
                    Buffers: shared hit=54
        SubPlan 1
          ->  Aggregate (actual rows=1 loops=31)
                Buffers: shared hit=63
                ->  Index Scan using refunds_payment_idx on refunds (actual rows=0 loops=31)
                      Index Cond: (payment_id = payments.id)
                      Buffers: shared hit=63
Planning:
  Buffers: shared hit=33
Planning Time: 2.044 ms
Execution Time: 1.358 ms
```

#### Payments, all time, page 100 (cursor)

```
Limit (actual rows=31 loops=1)
  Buffers: shared hit=317
  ->  Nested Loop (actual rows=31 loops=1)
        Buffers: shared hit=317
        ->  Nested Loop (actual rows=31 loops=1)
              Buffers: shared hit=201
              ->  Nested Loop (actual rows=31 loops=1)
                    Buffers: shared hit=108
                    ->  Nested Loop (actual rows=31 loops=1)
                          Join Filter: (branches.id = payments.branch_id)
                          Rows Removed by Join Filter: 44
                          Buffers: shared hit=15
                          ->  Index Scan Backward using payments_date_receipt_idx on payments (actual rows=31 loops=1)
                                Index Cond: (ROW(received_on, receipt_no, id) < ROW('2026-11-23'::date, 5279, '7c5c9025-a149-4680-b2a7-97d6b14aeb07'::uuid))
                                Buffers: shared hit=14
                          ->  Materialize (actual rows=2 loops=31)
                                Buffers: shared hit=1
                                ->  Seq Scan on branches (actual rows=3 loops=1)
                                      Buffers: shared hit=1
                    ->  Memoize (actual rows=1 loops=31)
                          Cache Key: payments.student_id
                          Cache Mode: logical
                          Hits: 0  Misses: 31  Evictions: 0  Overflows: 0  Memory Usage: 5kB
                          Buffers: shared hit=93
                          ->  Index Scan using students_pkey on students (actual rows=1 loops=31)
                                Index Cond: (id = payments.student_id)
                                Buffers: shared hit=93
              ->  Memoize (actual rows=1 loops=31)
                    Cache Key: payments.enrolment_id
                    Cache Mode: logical
                    Hits: 0  Misses: 31  Evictions: 0  Overflows: 0  Memory Usage: 5kB
                    Buffers: shared hit=93
                    ->  Index Scan using enrolments_pkey on enrolments (actual rows=1 loops=31)
                          Index Cond: (id = payments.enrolment_id)
                          Buffers: shared hit=93
        ->  Memoize (actual rows=1 loops=31)
              Cache Key: enrolments.batch_id
              Cache Mode: logical
              Hits: 4  Misses: 27  Evictions: 0  Overflows: 0  Memory Usage: 5kB
              Buffers: shared hit=54
              ->  Index Scan using batches_pkey on batches (actual rows=1 loops=27)
                    Index Cond: (id = enrolments.batch_id)
                    Buffers: shared hit=54
        SubPlan 1
          ->  Aggregate (actual rows=1 loops=31)
                Buffers: shared hit=62
                ->  Index Scan using refunds_payment_idx on refunds (actual rows=0 loops=31)
                      Index Cond: (payment_id = payments.id)
                      Buffers: shared hit=62
Planning:
  Buffers: shared hit=33
Planning Time: 1.975 ms
Execution Time: 0.799 ms
```

#### Payments, summary (count + net) last 60 days

```
Aggregate (actual rows=1 loops=1)
  Buffers: shared hit=336
  InitPlan 1 (returns $0)
    ->  Aggregate (actual rows=1 loops=1)
          Buffers: shared hit=8
          ->  Seq Scan on refunds rf (actual rows=0 loops=1)
                Filter: (payment_id = id)
                Rows Removed by Filter: 390
                Buffers: shared hit=8
  ->  Seq Scan on payments (actual rows=18983 loops=1)
        Filter: ((received_on >= '2026-10-03'::date) AND (received_on <= '2026-12-03'::date))
        Rows Removed by Filter: 3
        Buffers: shared hit=328
Planning:
  Buffers: shared hit=1
Planning Time: 0.294 ms
Execution Time: 3.455 ms
```

#### Dues, owner, page 1

```
Limit (actual rows=31 loops=1)
  Buffers: shared hit=789
  ->  Sort (actual rows=31 loops=1)
        Sort Key: students.name, enrolments.id
        Sort Method: top-N heapsort  Memory: 38kB
        Buffers: shared hit=789
        ->  Hash Join (actual rows=13467 loops=1)
              Hash Cond: (enrolments.branch_id = branches.id)
              Buffers: shared hit=789
              ->  Hash Join (actual rows=13467 loops=1)
                    Hash Cond: (batches.programme_id = programmes.id)
                    Buffers: shared hit=788
                    ->  Hash Join (actual rows=13467 loops=1)
                          Hash Cond: (enrolments.batch_id = batches.id)
                          Buffers: shared hit=787
                          ->  Hash Join (actual rows=13467 loops=1)
                                Hash Cond: (enrolments.student_id = students.id)
                                Buffers: shared hit=782
                                ->  Hash Left Join (actual rows=13467 loops=1)
                                      Hash Cond: (enrolments.id = rf.enrolment_id)
                                      Filter: ((enrolments.total_fee_paise - (COALESCE(pa.paid, '0'::bigint) - COALESCE(rf.refunded, '0'::bigint))) > 0)
                                      Buffers: shared hit=582
                                      ->  Hash Left Join (actual rows=13467 loops=1)
                                            Hash Cond: (enrolments.id = pa.enrolment_id)
                                            Buffers: shared hit=574
                                            ->  Seq Scan on enrolments (actual rows=13467 loops=1)
                                                  Filter: ((total_fee_paise > 0) AND (status = 'active'::enrolment_status))
                                                  Rows Removed by Filter: 40
                                                  Buffers: shared hit=246
                                            ->  Hash (actual rows=9495 loops=1)
                                                  Buckets: 16384  Batches: 1  Memory Usage: 648kB
                                                  Buffers: shared hit=328
                                                  ->  Subquery Scan on pa (actual rows=9495 loops=1)
                                                        Buffers: shared hit=328
                                                        ->  HashAggregate (actual rows=9495 loops=1)
                                                              Group Key: payments.enrolment_id
                                                              Batches: 1  Memory Usage: 1169kB
                                                              Buffers: shared hit=328
                                                              ->  Seq Scan on payments (actual rows=18986 loops=1)
                                                                    Buffers: shared hit=328
                                      ->  Hash (actual rows=385 loops=1)
                                            Buckets: 1024  Batches: 1  Memory Usage: 30kB
                                            Buffers: shared hit=8
                                            ->  Subquery Scan on rf (actual rows=385 loops=1)
                                                  Buffers: shared hit=8
                                                  ->  HashAggregate (actual rows=385 loops=1)
                                                        Group Key: refunds.enrolment_id
                                                        Batches: 1  Memory Usage: 61kB
                                                        Buffers: shared hit=8
                                                        ->  Seq Scan on refunds (actual rows=390 loops=1)
                                                              Buffers: shared hit=8
                                ->  Hash (actual rows=10050 loops=1)
                                      Buckets: 16384  Batches: 1  Memory Usage: 993kB
                                      Buffers: shared hit=200
                                      ->  Seq Scan on students (actual rows=10050 loops=1)
                                            Buffers: shared hit=200
                          ->  Hash (actual rows=245 loops=1)
                                Buckets: 1024  Batches: 1  Memory Usage: 30kB
                                Buffers: shared hit=5
                                ->  Seq Scan on batches (actual rows=245 loops=1)
                                      Buffers: shared hit=5
                    ->  Hash (actual rows=4 loops=1)
                          Buckets: 1024  Batches: 1  Memory Usage: 9kB
                          Buffers: shared hit=1
                          ->  Seq Scan on programmes (actual rows=4 loops=1)
                                Buffers: shared hit=1
              ->  Hash (actual rows=3 loops=1)
                    Buckets: 1024  Batches: 1  Memory Usage: 9kB
                    Buffers: shared hit=1
                    ->  Seq Scan on branches (actual rows=3 loops=1)
                          Buffers: shared hit=1
Planning:
  Buffers: shared hit=31
Planning Time: 4.654 ms
Execution Time: 49.399 ms
```

#### Dues, overdue only, page 1

```
Limit (actual rows=31 loops=1)
  Buffers: shared hit=1254
  ->  Sort (actual rows=31 loops=1)
        Sort Key: students.name, enrolments.id
        Sort Method: top-N heapsort  Memory: 37kB
        Buffers: shared hit=1254
        ->  Hash Join (actual rows=8463 loops=1)
              Hash Cond: (batches.programme_id = programmes.id)
              Buffers: shared hit=1254
              ->  Nested Loop (actual rows=8463 loops=1)
                    Buffers: shared hit=1253
                    ->  Hash Join (actual rows=8463 loops=1)
                          Hash Cond: (enrolments.batch_id = batches.id)
                          Buffers: shared hit=1247
                          ->  Hash Join (actual rows=8463 loops=1)
                                Hash Cond: (students.id = enrolments.student_id)
                                Buffers: shared hit=1242
                                ->  Seq Scan on students (actual rows=10050 loops=1)
                                      Buffers: shared hit=200
                                ->  Hash (actual rows=8463 loops=1)
                                      Buckets: 16384 (originally 2048)  Batches: 1 (originally 1)  Memory Usage: 1423kB
                                      Buffers: shared hit=1042
                                      ->  Hash Left Join (actual rows=8463 loops=1)
                                            Hash Cond: (enrolments.id = da.enrolment_id)
                                            Filter: (GREATEST('0'::bigint, (COALESCE(da.due_amt, '0'::bigint) - GREATEST((COALESCE(pa.paid, '0'::bigint) - COALESCE(rf.refunded, '0'::bigint)), '0'::bigint))) > 0)
                                            Rows Removed by Filter: 5004
                                            Buffers: shared hit=1042
                                            ->  Hash Left Join (actual rows=13467 loops=1)
                                                  Hash Cond: (enrolments.id = rf.enrolment_id)
                                                  Filter: ((enrolments.total_fee_paise - (COALESCE(pa.paid, '0'::bigint) - COALESCE(rf.refunded, '0'::bigint))) > 0)
                                                  Buffers: shared hit=582
                                                  ->  Hash Left Join (actual rows=13467 loops=1)
                                                        Hash Cond: (enrolments.id = pa.enrolment_id)
                                                        Buffers: shared hit=574
                                                        ->  Seq Scan on enrolments (actual rows=13467 loops=1)
                                                              Filter: ((total_fee_paise > 0) AND (status = 'active'::enrolment_status))
                                                              Rows Removed by Filter: 40
                                                              Buffers: shared hit=246
                                                        ->  Hash (actual rows=9495 loops=1)
                                                              Buckets: 16384  Batches: 1  Memory Usage: 648kB
                                                              Buffers: shared hit=328
                                                              ->  Subquery Scan on pa (actual rows=9495 loops=1)
                                                                    Buffers: shared hit=328
                                                                    ->  HashAggregate (actual rows=9495 loops=1)
                                                                          Group Key: payments.enrolment_id
                                                                          Batches: 1  Memory Usage: 1169kB
                                                                          Buffers: shared hit=328
                                                                          ->  Seq Scan on payments (actual rows=18986 loops=1)
                                                                                Buffers: shared hit=328
                                                  ->  Hash (actual rows=385 loops=1)
                                                        Buckets: 1024  Batches: 1  Memory Usage: 30kB
                                                        Buffers: shared hit=8
                                                        ->  Subquery Scan on rf (actual rows=385 loops=1)
                                                              Buffers: shared hit=8
                                                              ->  HashAggregate (actual rows=385 loops=1)
                                                                    Group Key: refunds.enrolment_id
                                                                    Batches: 1  Memory Usage: 61kB
                                                                    Buffers: shared hit=8
                                                                    ->  Seq Scan on refunds (actual rows=390 loops=1)
                                                                          Buffers: shared hit=8
                                            ->  Hash (actual rows=13467 loops=1)
                                                  Buckets: 16384  Batches: 1  Memory Usage: 865kB
                                                  Buffers: shared hit=460
                                                  ->  Subquery Scan on da (actual rows=13467 loops=1)
                                                        Buffers: shared hit=460
                                                        ->  HashAggregate (actual rows=13467 loops=1)
                                                              Group Key: fee_instalments.enrolment_id
                                                              Batches: 1  Memory Usage: 1425kB
                                                              Buffers: shared hit=460
                                                              ->  Seq Scan on fee_instalments (actual rows=31167 loops=1)
                                                                    Filter: (due_on < '2026-12-03'::date)
                                                                    Rows Removed by Filter: 9246
                                                                    Buffers: shared hit=460
                          ->  Hash (actual rows=245 loops=1)
                                Buckets: 1024  Batches: 1  Memory Usage: 30kB
                                Buffers: shared hit=5
                                ->  Seq Scan on batches (actual rows=245 loops=1)
                                      Buffers: shared hit=5
                    ->  Memoize (actual rows=1 loops=8463)
                          Cache Key: enrolments.branch_id
                          Cache Mode: logical
                          Hits: 8460  Misses: 3  Evictions: 0  Overflows: 0  Memory Usage: 1kB
                          Buffers: shared hit=6
                          ->  Index Scan using branches_pkey on branches (actual rows=1 loops=3)
                                Index Cond: (id = enrolments.branch_id)
                                Buffers: shared hit=6
              ->  Hash (actual rows=4 loops=1)
                    Buckets: 1024  Batches: 1  Memory Usage: 9kB
                    Buffers: shared hit=1
                    ->  Seq Scan on programmes (actual rows=4 loops=1)
                          Buffers: shared hit=1
Planning:
  Buffers: shared hit=31
Planning Time: 7.995 ms
Execution Time: 65.161 ms
```

#### Dues, summary (total, overdue, counts)

```
Aggregate (actual rows=1 loops=1)
  Buffers: shared hit=1242
  ->  Hash Left Join (actual rows=13467 loops=1)
        Hash Cond: (enrolments.id = da.enrolment_id)
        Buffers: shared hit=1242
        ->  Hash Join (actual rows=13467 loops=1)
              Hash Cond: (enrolments.student_id = students.id)
              Buffers: shared hit=782
              ->  Hash Left Join (actual rows=13467 loops=1)
                    Hash Cond: (enrolments.id = rf.enrolment_id)
                    Filter: ((enrolments.total_fee_paise - (COALESCE(pa.paid, '0'::bigint) - COALESCE(rf.refunded, '0'::bigint))) > 0)
                    Buffers: shared hit=582
                    ->  Hash Left Join (actual rows=13467 loops=1)
                          Hash Cond: (enrolments.id = pa.enrolment_id)
                          Buffers: shared hit=574
                          ->  Seq Scan on enrolments (actual rows=13467 loops=1)
                                Filter: ((total_fee_paise > 0) AND (status = 'active'::enrolment_status))
                                Rows Removed by Filter: 40
                                Buffers: shared hit=246
                          ->  Hash (actual rows=9495 loops=1)
                                Buckets: 16384  Batches: 1  Memory Usage: 648kB
                                Buffers: shared hit=328
                                ->  Subquery Scan on pa (actual rows=9495 loops=1)
                                      Buffers: shared hit=328
                                      ->  HashAggregate (actual rows=9495 loops=1)
                                            Group Key: payments.enrolment_id
                                            Batches: 1  Memory Usage: 1169kB
                                            Buffers: shared hit=328
                                            ->  Seq Scan on payments (actual rows=18986 loops=1)
                                                  Buffers: shared hit=328
                    ->  Hash (actual rows=385 loops=1)
                          Buckets: 1024  Batches: 1  Memory Usage: 30kB
                          Buffers: shared hit=8
                          ->  Subquery Scan on rf (actual rows=385 loops=1)
                                Buffers: shared hit=8
                                ->  HashAggregate (actual rows=385 loops=1)
                                      Group Key: refunds.enrolment_id
                                      Batches: 1  Memory Usage: 61kB
                                      Buffers: shared hit=8
                                      ->  Seq Scan on refunds (actual rows=390 loops=1)
                                            Buffers: shared hit=8
              ->  Hash (actual rows=10050 loops=1)
                    Buckets: 16384  Batches: 1  Memory Usage: 600kB
                    Buffers: shared hit=200
                    ->  Seq Scan on students (actual rows=10050 loops=1)
                          Buffers: shared hit=200
        ->  Hash (actual rows=13467 loops=1)
              Buckets: 16384  Batches: 1  Memory Usage: 865kB
              Buffers: shared hit=460
              ->  Subquery Scan on da (actual rows=13467 loops=1)
                    Buffers: shared hit=460
                    ->  HashAggregate (actual rows=13467 loops=1)
                          Group Key: fee_instalments.enrolment_id
                          Batches: 1  Memory Usage: 1425kB
                          Buffers: shared hit=460
                          ->  Seq Scan on fee_instalments (actual rows=31167 loops=1)
                                Filter: (due_on < '2026-12-03'::date)
                                Rows Removed by Filter: 9246
                                Buffers: shared hit=460
Planning:
  Buffers: shared hit=13
Planning Time: 0.978 ms
Execution Time: 46.975 ms
```

#### Timetable page: one day, owner, 200 classes

```
Limit (actual rows=80 loops=1)
  Buffers: shared hit=271
  ->  Result (actual rows=80 loops=1)
        Buffers: shared hit=271
        ->  Sort (actual rows=80 loops=1)
              Sort Key: timetable_occurrences.date, timetable_occurrences.start_min, timetable_occurrences.id
              Sort Method: quicksort  Memory: 45kB
              Buffers: shared hit=111
              ->  Hash Left Join (actual rows=80 loops=1)
                    Hash Cond: (timetable_occurrences.exception_id = timetable_exceptions.id)
                    Buffers: shared hit=111
                    ->  Hash Left Join (actual rows=80 loops=1)
                          Hash Cond: (timetable_occurrences.teacher_id = users.id)
                          Buffers: shared hit=110
                          ->  Hash Join (actual rows=80 loops=1)
                                Hash Cond: (timetable_occurrences.branch_id = branches.id)
                                Buffers: shared hit=108
                                ->  Hash Join (actual rows=80 loops=1)
                                      Hash Cond: (timetable_occurrences.batch_id = batches.id)
                                      Buffers: shared hit=107
                                      ->  Hash Right Join (actual rows=80 loops=1)
                                            Hash Cond: (timetable_slots.id = timetable_occurrences.slot_id)
                                            Buffers: shared hit=102
                                            ->  Seq Scan on timetable_slots (actual rows=988 loops=1)
                                                  Buffers: shared hit=17
                                            ->  Hash (actual rows=80 loops=1)
                                                  Buckets: 1024  Batches: 1  Memory Usage: 21kB
                                                  Buffers: shared hit=85
                                                  ->  Seq Scan on timetable_occurrences (actual rows=80 loops=1)
                                                        Filter: ((date >= '2026-12-07'::date) AND (date <= '2026-12-07'::date))
                                                        Rows Removed by Filter: 3873
                                                        Buffers: shared hit=85
                                      ->  Hash (actual rows=245 loops=1)
                                            Buckets: 1024  Batches: 1  Memory Usage: 26kB
                                            Buffers: shared hit=5
                                            ->  Seq Scan on batches (actual rows=245 loops=1)
                                                  Buffers: shared hit=5
                                ->  Hash (actual rows=3 loops=1)
                                      Buckets: 1024  Batches: 1  Memory Usage: 9kB
                                      Buffers: shared hit=1
                                      ->  Seq Scan on branches (actual rows=3 loops=1)
                                            Buffers: shared hit=1
                          ->  Hash (actual rows=71 loops=1)
                                Buckets: 1024  Batches: 1  Memory Usage: 13kB
                                Buffers: shared hit=2
                                ->  Seq Scan on users (actual rows=71 loops=1)
                                      Buffers: shared hit=2
                    ->  Hash (actual rows=1 loops=1)
                          Buckets: 1024  Batches: 1  Memory Usage: 9kB
                          Buffers: shared hit=1
                          ->  Seq Scan on timetable_exceptions (actual rows=1 loops=1)
                                Buffers: shared hit=1
        SubPlan 1
          ->  Seq Scan on users u2 (actual rows=1 loops=80)
                Filter: (id = timetable_slots.teacher_id)
                Rows Removed by Filter: 70
                Buffers: shared hit=160
Planning:
  Buffers: shared hit=23
Planning Time: 3.129 ms
Execution Time: 1.490 ms
```

