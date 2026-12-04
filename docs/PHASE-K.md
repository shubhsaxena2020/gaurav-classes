# PHASE K: scale rehearsal (concurrency, 10,000 students)

Measured 4 Dec 2026. Earlier SCALE-* docs timed single server functions on one warm connection. This phase puts many people on the app at the same time. Nothing here touched the live database or the live site: everything ran against a throw-away Postgres 16 in Docker (`gc-k-pg`, 127.0.0.1 only, `--cpus=2`, removed afterwards) and one local `next start -p 3217` (production build, `NODE_ENV=production`).

Status: **finished** = seed, harness, student / parent / teacher / admin / burst baselines, three fixes with before and after, DB size. **Not measured** (stopped early on request): the "after" runs at 50 and 100 users for teachers and students, the "after" burst, the mixed-role run at several steps, the run through the slow-link proxy, and the Playwright suite (only unit tests and tsc were run after the changes).

## Method

- **Dataset** (seed chain of SCALE-E plus `scripts/seed-scale-k.ts`): 10,050 students, 245 batches, 36,397 enrolments, 87,738 payments (after load), 40,413 instalments, 3,990 attendance sheets, 17,658 exceptions, 173,654 monthly attendance rows, 3,997 student logins, 7,017 parent logins, 7,369 parent links, 14,400 homework, 376,197 homework-done rows, 30,000 teacher remarks, 300 wins, 20,000 document rows, 11,520 syllabus units, 78,706 session feedback rows, 289 notices with 325,265 recipient rows (spread over 280 days). The K seed refuses non-localhost hosts.
- **Server**: production build, one `next start` process. Pool settings are the ones in `src/db/index.ts` (`DB_POOL_MAX` default 5, `max_pipeline: 1`, `prepare: false`); production's env value could not be read (rule: no prod secrets), so 5 is assumed.
- **Sessions**: `scripts/load-k/mint-sessions.ts` inserts a `user_sessions` row and signs the same `gc_session` JWT the login action makes, for 1,200 students, 800 parents, 40 teachers and the owner and two branch admins. Login itself is not in the load: it is one bcrypt compare (about 60 to 100 ms of CPU) per person per day.
- **Load generator**: k6 in Docker (`grafana/k6`, `--cpus=1`, `host.docker.internal`). Reasons: per-route p50/p95/p99 tags, a staggered start, multipart server-action POSTs built by hand (attendance save, homework, remark, fee payment, notice publish all go through the real server actions), and a constant-arrival-rate executor for the burst. Scenario file: `scripts/load-k/k6.js`. Each VU waits 1 to 3 s between clicks, so one VU is roughly 3 to 5 signed-in people (people read a page for 5 to 15 s). Runs are 60 s.
- **DB side**: `pg_stat_statements` reset before each run, sampled connections each second, Node CPU from the process counters (`scripts/load-k/run.sh`).
- The laptop's Docker port forward already costs about 4 ms per round trip (measured with `select 1`), which is close to Vercel bom1 to the Supabase pooler, so the baseline already includes a realistic round trip. `scripts/load-k/delay-proxy.mjs` can add more; it was not used for the numbers below.

## Baseline (before any change)

One server instance, `DB_POOL_MAX` 5. Total RPS, then p50 / p95 / p99 in ms, failed = non-200.

| Scenario | Users (VUs) | RPS | p50 | p95 | p99 | Failed | Node CPU |
|---|---|---|---|---|---|---|---|
| Students | 25 | 10.9 | 110 | 307 | 393 | 0 | 49% of a core |
| Students | 50 | 18.8 | 336 | 1,293 | 1,637 | 0 | 83% |
| Students | 100 | 19.5 | 2,599 | 5,855 | 6,992 | 0 | 94% |
| Students | 200 | 19.8 | 7,640 | 14,762 | 15,341 | 0 | 104% |
| Parents | 25 | 10.7 | 126 | 343 | 575 | 0 | 49% |
| Parents | 100 | 19.7 | 2,787 | 4,652 | 8,503 | 0 | 91% |
| Teachers | 25 | 11.2 | 86 | 221 | 286 | 0 (the first runs' POST check was wrong, see below) | - |
| Teachers | 50 | 21.9 | 150 | 466 | 748 | 0 | 82% |
| Teachers | 100 | 26.3 | 1,302 | 3,870 | 4,526 | 0 | 105% |
| Admins + owner | 25 | 7.5 | 507 | 1,700 | 17,893 | 0 | 64% |
| Admins + owner | 50 | 9.0 | 1,533 | 5,852 | 36,543 | 0 | 82% |
| Admins + owner | 100 | 7.1 | 6,467 | 31,293 | 59,998 | CSV export timeouts | 66% |
| Burst: 1,000 students open /home then /notices inside 60 s (16.7 arrivals/s) | - | 9.7 | 10,772 | 45,136 | 54,347 | 0 | 122% |

Per route at 25 users (students): /home p50 156 / p95 328, /progress 143 / 322, /statement 86 / 185, /homework 72 / 139, /notices 61 / 145, /inbox 56 / 109. Teachers at 25: attendance save POST p50 175 / p95 274, attendance page 92 / 176, portal 79 / 144, homework create POST 103 / 209, remark POST 77 / 160. Admins at 25: dashboard 583 / 1,253, fee payment POST 1,062 / 2,467, announcements 564 / 948, fees/dues 513 / 1,157, CSV export **9,449 / 19,014**.

(The teacher POSTs were counted as failures in the first teacher runs because my success check matched the harmless text `"error":"$undefined"` in the page payload; their latency figures are valid, the check is fixed in `k6.js`.)

**Reading it.**
1. **One instance saturates at about 19 to 26 requests per second**, with the Node process at 100% of one core. Postgres is not the limit here: at 100 student users the database was running at most 6 connections and its total execution time was a few seconds in a minute. Past the knee, extra users only add queue time (p50 2.6 s at 100 users, 7.6 s at 200). Cost is about 40 to 60 ms of CPU per page, spread thinly: drizzle query building about 17%, postgres.js about 15%, React render about 20%, the rest framework (CPU profile of a mixed run).
2. Pages issue many statements: student /home **52**, student /progress **67**, parent /home 50, teacher /portal 24, owner /dashboard 32 (the dashboard's DB time alone is 458 ms). Each statement costs a round trip in production.
3. Heavy admin queries: the outstanding-fees aggregate (130 to 200 ms each, run twice per owner dashboard at 36,000 enrolments), the notices read counts (110 to 215 ms), the owner's remarks and homework lists (a full sort of 30,000 / 14,700 rows, 38 to 47 ms a page) and the CSV export, which pulled 50 rows at a time (100 chunks, 205 statements, 4.5 to 15 s, 20 s p50 at 50 users) and held a pool connection the whole time.
4. The 1,000-student burst needs about 33 requests per second for a minute; one instance does 10 to 17. It queued: p50 /home 14 s. It is only a problem if the platform does not add instances (see the verdict).
5. No lock waits were seen (0 waiters in every sample), no errors, no pool timeouts. Connections never exceeded the pool size plus the monitor.

## Fixes, with before and after

Same scenario, same data (the database also gained the load-test writes between runs, so the "after" is slightly harder).

| Fix | Before | After |
|---|---|---|
| **CSV export** (`/api/r3/export`): read in chunks of 250 instead of 50 (new `MAX_EXPORT_PAGE`, screens still page by 20 to 30), and count enrolled students once per page instead of once per row (`listStaffHomework`) | homework export: 205 statements, DB 4.1 s, 4.5 to 15 s wall; remarks export 104 statements, 0.87 s. Under 25 admin users: p50 9.4 s, p95 19 s | homework export: 64 statements, DB 0.6 s, **1.25 s** wall; remarks export 24 statements, 0.2 s. Under 25 admin users: p50 **1.4 s**, p95 3.7 s |
| **Migration 0017** (additive: two partial indexes `homework_due_idx`, `teacher_remarks_created_idx`) so the owner's newest-first lists stop sorting the whole table | owner /remarks DB 44.7 ms, /homework 22.7 ms | /remarks **5.1 ms**, /homework 13 to 16 ms |
| **Owner dashboard**: the key numbers and the branch cards each ran the full dues scan; now one per-branch statement per request (`duesByBranchOnce`, React `cache`) and the total is the sum of the branch rows | 32 statements, DB 458 ms, 25 users: p50 583 ms / p95 1,253 ms | 30 statements, DB 329 ms, 25 users: p50 **410** / p95 1,172 |
| **Student /home**: today's classes and the week's changes come from one read (`homeClasses`), and the tests list is read once and shared with the latest results | 52 statements | 49 statements (parent 50 to 48) |

Also at 25 admin users after: fee payment POST p50 1,062 to 493 ms. At 50 admin users the "after" run did **not** improve (4.3 rps, p50 5.9 s); that run followed many notice publishes of the earlier runs (each branch notice writes 5,000 to 9,000 recipient rows, 186,000 rows by then) and was not analysed further. Treat 50 admins on one instance as a known weak spot (`not measured` further).

Migration 0017 is **additive** (two `CREATE INDEX`, no table or column change) and was applied with the normal migrator on the scratch database. Apply it before deploying code; nothing in the old code breaks without it, the lists are only slower.

Tests: `npx tsc --noEmit` clean; Vitest (new tests: page-size clamp and cursor chain for homework and remarks, `homeClasses` equals `todaysClasses` plus `upcomingChanges`, the shared dues total equals `totalDues` for owner and branch admin). Playwright specs were **not** run in this phase.

## DB size estimate (500 MB Supabase free limit)

`pg_database_size` after the seed and the load runs: **465 MB**, of which about 83 MB are the 186,000 recipient rows of notices published by the load test itself; so one academic year at 10,000 students is about **380 MB** (indexes about 258 MB of the total). The retention job removes opened notifications after 90 days and every notification after 180, so a steady state is nearer **330 MB**. Biggest tables: `notification_recipients` 218 MB (448 bytes a row including three indexes; every notice writes a row per student and per parent, 17,000 for an every-branch notice), `homework_done` 46 MB, `attendance_monthly` 42 MB, `payments` 36 MB, `session_feedback` 21 MB, `attempts` 16 MB, `students` 14 MB. In short: 10,000 students fit in 500 MB for one year, with about a quarter of room; a second year of payments and attendance, or heavy notice use, does not.

## What production adds that this cannot show

- **Browser prefetch (the first real-world bottleneck, from live request logs).** On every page load the sidebar's `next/link` prefetch fires about 40 server renders at once (GET /reports, /fees/payments, /feedback, /notes, /approvals, /inbox and so on, all inside one second, many as separate function invocations). A real click queues behind them and people see 5+ seconds with no feedback, because `src/app/(app)` has no `loading.tsx`. HTTP load tests do not reproduce this (k6 does not prefetch). It multiplies the per-page load several times and is cheaper to remove than anything above: sidebar prefetch off or hover-only, plus loading skeletons. Not fixed here; round R4 owns it.
- **Vercel**: functions scale out, so the 20 to 26 requests per second per instance above is a per-instance figure, not the site limit. Fluid compute shares an instance between concurrent requests (one vCPU class), so CPU per page (40 to 60 ms) is what you pay for, and a burst needs a few new instances (cold start about 0.5 to 1 s plus first connection through the pooler). Check the plan's concurrency limit in the Vercel dashboard (not measured here).
- **Supabase free pooler**: every instance opens up to 5 connections (`DB_POOL_MAX`), so 20 instances is 100 client connections. The free plan's pooler and Postgres connection ceilings (a few hundred client connections, a small pool to Postgres) and the shared 2-core, 1 GB database are the limits that matter. Locally Postgres used well under one core during the student runs (about 11 ms of DB time per /home), so on paper one database serves 10 to 15 instances of student traffic, but the free instance's burst CPU credits and the 500 MB cap were not simulated.
- **Round trips**: statements per page multiply by the Mumbai round trip (2 to 5 ms): /home 49 statements, /progress 67, with at most 5 in flight per instance. Fewer statements is the lever that also saves CPU.

## Verdict

- **Per instance**: about 20 pages per second (about 50 to 80 people actively clicking) before pages take seconds. Past that it is a queue, not an error: nothing failed in any run.
- **Site**: if Vercel scales out as designed, the morning peak of 1,000 students in a minute (about 33 requests per second) needs roughly 2 to 3 instances, which is fine for the pooler (about 15 connections). I could not verify the scale-out locally.
- **First real bottleneck**: the sidebar prefetch storm and the missing loading states (it makes every click wait behind about 40 renders), then Node CPU per page and the statement count, then the heavy admin pages (dashboard, dues, notices list, CSV export) when several admins use them at once, then storage.
- **Upgrades and timing**: at about 10,000 students the free database is close to full in one year (380 MB); plan the Supabase **Pro** plan (8 GB, dedicated resources, more connections) before the second year, or when notices to the whole centre become daily; Vercel **Pro** when the Hobby limits (CPU time, concurrency) show up in the dashboard or when a launch day with every student at once is expected. Up to about 3,000 to 5,000 students the current setup is comfortable after R4's prefetch fix.

## How to re-run

1. `docker run -d --name gc-k-pg --cpus=2 -p 127.0.0.1:55450:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=gc_scale postgres:16 -c shared_preload_libraries=pg_stat_statements`, then `create extension pg_stat_statements`.
2. `MIGRATE_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55450/gc_scale npm run db:migrate`, then with `SCALE_PG_URL` the same URL: `seed-scale.ts`, `seed-scale-attendance.ts`, `seed-scale-year.ts`, `seed-scale-notifications.ts`, `seed-scale-k.ts` (in `scripts/`).
3. `npm run build`, then `DATABASE_URL=<same> AUTH_SECRET=<32+ chars> NODE_ENV=production node node_modules/next/dist/bin/next start -p 3217`.
4. `SCALE_PG_URL=<same> AUTH_SECRET=<same> npx tsx scripts/load-k/mint-sessions.ts <dir>/sessions.json`.
5. `scripts/load-k/sweep.sh students "25 50 100" 60s <dir>` (also `parents`, `teachers`, `admins`, `mix`); burst: `K6_ENV="-e BURST_N=1000 -e BURST_S=60" scripts/load-k/run.sh burst 1000 60s <dir>`. Every script refuses non-local hosts.
6. Remove the container and stop the server afterwards.
