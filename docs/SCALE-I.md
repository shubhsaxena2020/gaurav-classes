# SCALE-I: summary tables, reports and streamed CSV at 10,000 students and a year of activity

Measured 3 Dec 2026 on a **local** Postgres 16 (Docker container `gc-i-pg`, bound to 127.0.0.1 only, `--cpus=2`, removed afterwards) with the phase A seed (`scripts/seed-scale.ts`: 10,050 students over three branches, 245 batches, 13,507 active enrolments), the phase D attendance seed (`scripts/seed-scale-attendance.ts`) and **a year of simulated activity** (`scripts/seed-scale-year.ts`). Both timing scripts refuse any host except localhost; nothing here touched the live database.

How it was measured: `scripts/scale-timings-i.ts` calls the same server functions the pages and the route handler call, through postgres.js with `max_pipeline: 1` (the production setting), a warm connection and no network. Each figure is the whole server function, every statement of it (the "SQL statements" column), the median and p95 of 9 runs (15 for the dashboard). The live database is Supabase in Mumbai behind the transaction pooler, so a page costs its statement count times the round trip on top; every page below is 1 to 7 statements, and the dashboard's seven run in parallel.

Command: `SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55439/gc_scale NODE_OPTIONS=--expose-gc npx tsx scripts/scale-timings-i.ts`

## The data it was measured against

| Table | Rows |
|---|---|
| students | 10,050 |
| enrolments (active / completed) | 13,507 / 22,890 |
| payments | **87,618** (a year, 4 modes, 3 branches) |
| refunds | 1,508 |
| `collections_daily` | 3,979 (about 11 a day: 3 branches x 4 modes x 365 days, less the empty ones) |
| `attendance_monthly` | 171,755 (12 months) |
| tests / `test_stats` | 1,205 / 1,201 |
| attempts (all submitted) | **57,272** |

Before any timing the script runs the reconcile: **all summary totals equal their source rows exactly**: collections 3,979 summary rows = 3,979 source groups, received 65,856,286,544 paise on both sides, refunded 241,160,417 on both sides; tests attempts 57,272 = 57,272, marks 93,940,800 = 93,940,800.

## Reads


| Read | Rows | SQL statements | Median ms | p95 ms | Max ms |
|---|---|---|---|---|---|
| Dashboard (all seven reads together), owner | 7 | 7 | 100 | 229 | 229 |
| Dashboard, Geeta Nagar branch admin | 7 | 7 | 62 | 119 | 119 |
|   Collected today (feeSummary, from the daily summary) | - | 1 | 3 | 7 | 7 |
|   Fees outstanding (totalDues, set-based) | - | 1 | 98 | 119 | 119 |
| Collections report, this month, owner | 10 | 3 | 12 | 16 | 16 |
| Collections report, the whole year, owner | 500 | 3 | 18 | 35 | 35 |
| Collections report, the whole year, Geeta Nagar | 500 | 3 | 16 | 31 | 31 |
| Dues report, most overdue first, page 1 (30 rows) + totals | 30 | 3 | 131 | 250 | 250 |
| Dues report, most overdue first, a page ~5,000 students deep | 50 | 2 | 129 | 143 | 143 |
| Dues report, by name, page 1 (the old order) | 30 | 2 | 126 | 144 | 144 |
| Attendance report, this month, below 75% (limit 200), owner | 200 | 4 | 31 | 47 | 47 |
| Attendance report, a month 6 months back, owner | 200 | 4 | 38 | 49 | 49 |
| Tests report, last 90 days, page 1 + batch roll-up + totals, owner | 30 | 3 | 8 | 25 | 25 |

The target was 1.5 s of server time; **everything is between 3 and 131 ms**. The dashboard (seven reads together) is **100 ms for the owner, 62 ms for a branch admin**; its slowest part is the existing "Fees outstanding" total (98 ms), which reads every payment (see below). "Collected today" went from two aggregate scans of `payments` and `refunds` to **3 ms and 7 buffers** over `collections_daily`.

- **Collections report**: 12 to 18 ms for a month or a whole year; it reads 11 summary rows per day instead of every payment, so it costs the same with ten times the payments.
- **Dues report** (most overdue first or by name, page 1 or page 5,000): 126 to 131 ms, all of it the grouped payments scan; the sort and the keyset cursor add nothing measurable.
- **Attendance report**: 31 to 38 ms (phase D's summary).
- **Tests report**: 8 to 10 ms for 90 days or a year, from 1,201 summary rows.

## Streamed CSV and memory

The route handler reads the export in chunks of 1,000 rows (keyset cursor) and pulls the next chunk only when the client has taken the previous piece. The script runs exactly that code path (`planExport` and `csvText`, which `csvStream` wraps), forces a garbage collection before and after, and samples `process.memoryUsage()` every five pieces.


| Export | Rows | CSV MB | Pieces | ms | Heap before MB | Heap peak MB | Heap after MB | RSS peak MB |
|---|---|---|---|---|---|---|---|---|
| Test results, last 20 days | 6,180 | 0.6 | 8 | 277 | 19.8 | 30.6 | 19.9 | 127.2 |
| Test results, whole year | 57,272 | 5.6 | 59 | 1436 | 19.9 | 31.9 | 20.0 | 129.0 |
| Dues, everyone, most overdue first | 13,467 | 1.3 | 16 | 3230 | 20.0 | 46.9 | 19.0 | 162.0 |
| Attendance, this month | 10,803 | 0.8 | 12 | 489 | 19.1 | 46.8 | 19.3 | 162.4 |
| Collections, whole year | 3,979 | 0.2 | 6 | 47 | 19.1 | 26.2 | 19.2 | 162.4 |

Peak heap growth: 10.7 MB at 6,180 rows, 12.0 MB at 57,272 rows.
Buffered baseline (all rows in an array, then one CSV string): 57,272 rows, 5.6 MB of CSV, heap grew 78.4 MB.

**Reading it**: the heap before an export is 19 to 20 MB and **returns to 19 to 20 MB afterwards**; the peak is 27 to 47 MB whatever the size: **10.7 MB above the start at 6,180 rows, 12.0 MB at 57,272 rows** (nine times the rows, 12% more memory; the difference is a few more garbage pieces waiting for collection). The dues and attendance peaks are higher (47 MB) because each 1,000-row chunk carries its instalment and exception sets with it. The same 57,272 rows built the old way (every row in an array, then one string) grew the heap by **78.4 MB**, and grows with the row count.

### The same thing through the real route handler

`scripts/measure-export-http.mjs` signs in as the demo owner against a **local production server** (`next start`, pointed at the local scale database) and downloads the exports over HTTP, sampling the server process's working set every 150 ms. Windows working set only goes down when V8 collects, so it climbs in steps and falls in steps; what matters is that it does not keep climbing. The server was then started with the heap **capped at 64 MB** (`NODE_OPTIONS=--max-old-space-size=64`): an export that held its rows would not fit.

| Download (server heap capped at 64 MB) | HTTP | Rows | MB sent | ms | Server RSS before MB | peak MB | after MB |
|---|---|---|---|---|---|---|---|
| Test results, whole year, #1 | 200 | 57,272 | 5.6 | 3092 | 183 | 185 | 185 |
| #2 | 200 | 57,272 | 5.6 | 3703 | 185 | 190 | 189 |
| #3 | 200 | 57,272 | 5.6 | 2989 | 189 | 191 | 191 |
| #4 | 200 | 57,272 | 5.6 | 3135 | 191 | 192 | 192 |
| #5 | 200 | 57,272 | 5.6 | 3432 | 192 | 193 | 192 |
| #6 | 200 | 57,272 | 5.6 | 2447 | 192 | 193 | **134** |
| #7 | 200 | 57,272 | 5.6 | 3119 | 134 | 142 | 141 |
| #8 to #12 | 200 | 57,272 | 5.6 | 2437 to 2977 | 141 to 167 | 148 to 172 | 148 to 172 |

Twelve downloads of 57,272 rows in a row, every one complete, the server still healthy (`/api/health` ok) with a 64 MB heap; the working set dropped by 58 MB at download #6 when V8 collected, i.e. it was garbage, not retained rows. (An uncapped run of the same downloads gave 1.5 to 2.0 s each and the same plateau: 134 to 223 MB working set over 15 downloads, in steps.) The times in this table are slower than the in-process ones above because the browser-side reader, PowerShell sampling and the server share a 4-core laptop.

## The slow-job path

Queuing a year of test results (57,272 rows): **55 ms** to create the export row and the job; the job then builds the whole export (same plan, streamed through gzip) in **1,516 ms** into a **0.5 MB** file (5.6 MB of CSV). Only the compressed bytes are ever held. Retention deletes it after 3 days.

## Building the summaries (the backfill)

`scripts/backfill-summaries.ts` on this dataset: **`collections_daily` 3,979 rows in 191 ms** (87,618 payments and 1,508 refunds), **`test_stats` 1,201 rows in 146 ms** (57,272 attempts), then the reconcile: **0 differing rows** in both tables. Each holds an exclusive lock on its own summary table for that time (readers are not blocked; a payment being saved at that moment waits that long).

## Growth

`collections_daily` adds one row per branch, day and mode that has a receipt or refund: at most 3 branches x 4 modes x 365 = 4,380 rows a year (3,979 here), about 300 KB with its index, however many students there are. `test_stats` adds one row per test (1,201 here, about 150 KB). `report_exports` holds at most three days of gzipped files, 0.5 MB for the biggest export measured. Together the new tables stay under 1 MB a year at this scale.

## What is still the heaviest

**Fees outstanding / the dues report (84 to 112 ms of execution, 2,861 buffers)**: the plan below is the whole cost. It reads every payment (87,618 rows, `Seq Scan on payments`, 1,511 buffers) to aggregate them by enrolment, then hash-joins the result with the 13,467 open enrolments. The cost therefore grows with the number of payments ever recorded (it was 60 to 70 ms in the phase A seed with 19,000 payments) and not with the page size or the sort. At ten times this ledger it would be about a second. It is the one read that is not constant, and the first thing to summarise further (open items in `PHASE-I.md`).

## EXPLAIN (ANALYZE, BUFFERS)

#### Collected today (dashboard, fees page), from `collections_daily`

```
Aggregate (actual rows=1 loops=1)
  Buffers: shared hit=7
  ->  Bitmap Heap Scan on collections_daily (actual rows=4 loops=1)
        Recheck Cond: ((day >= '2026-12-03'::date) AND (day <= '2026-12-03'::date))
        Heap Blocks: exact=5
        Buffers: shared hit=7
        ->  Bitmap Index Scan on collections_daily_day_idx (actual rows=7 loops=1)
              Index Cond: ((day >= '2026-12-03'::date) AND (day <= '2026-12-03'::date))
              Buffers: shared hit=2
Planning:
  Buffers: shared hit=6
Planning Time: 0.161 ms
Execution Time: 0.053 ms
```

Seven buffers and 0.05 ms, against two sequential scans of `payments` and `refunds` before this phase.

#### Dues report, most overdue first, page 1 (the shape of the plan; the full plan has the same joins as the totals query)

```
Limit (actual rows=31 loops=1)
  Buffers: shared hit=2868
  ->  Sort (actual rows=31 loops=1)
        Sort Key: ((- GREATEST('0'::bigint, (COALESCE(da.due_amt, '0'::bigint) - GREATEST((COALESCE((sum(payments.amount_paise)), '0'::bigint) - COALESCE(rf.refunded, '0'::bigint)), '0'::bigint))))), students.name, enrolments.id
        Sort Method: top-N heapsort  Memory: 42kB
        Buffers: shared hit=2868
        ->  Hash Left Join (actual rows=13467 loops=1)
              Hash Cond: (enrolments.id = da.enrolment_id)
              Buffers: shared hit=2868
              ->  Hash Join (actual rows=13467 loops=1)
                    Hash Cond: (enrolments.branch_id = branches.id)
                    Buffers: shared hit=2408
                    ->  Hash Join (actual rows=13467 loops=1)
                          Hash Cond: (batches.programme_id = programmes.id)
        ... (elided: the same joins as the totals query: students, batches, programmes, branches, refunds and the instalments aggregate)
Planning Time: 8.401 ms
Execution Time: 112.466 ms
```

The `Sort Key` is the overdue amount negated, then name, then id: "most overdue first" with every column ascending, which is what lets one row comparison serve as the keyset cursor. It is a top-N heapsort of 31 rows over the 13,467 hash-joined rows, so the cost is the payments aggregate, not the sort.

## Reproduce

```
docker run -d --name gc-i-pg -p 127.0.0.1:55439:5432 -e POSTGRES_PASSWORD=postgres --cpus=2 postgres:16
docker exec gc-i-pg psql -U postgres -c "create database gc_scale"
export SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55439/gc_scale
MIGRATE_DATABASE_URL=$SCALE_PG_URL npm run db:migrate
npx tsx scripts/seed-scale.ts && npx tsx scripts/seed-scale-attendance.ts && npx tsx scripts/seed-scale-year.ts   # about 3 minutes
NODE_OPTIONS=--expose-gc npx tsx scripts/scale-timings-i.ts
MIGRATE_DATABASE_URL=$SCALE_PG_URL npx tsx scripts/reconcile-summaries.ts
docker rm -f gc-i-pg
```
