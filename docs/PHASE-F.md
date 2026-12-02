# PHASE-F: background jobs, web push, retention

Built 3 Dec 2026 from `docs/ERP-STUDY.md` sections 4.5, 4.7 and 5 (row F). Phases A to E (`docs/PHASE-AB.md`, `PHASE-D.md`, `PHASE-E.md`, `PHASE-C.md`) are on `main` but **not deployed or migrated on the live database**; this phase is local only too: nothing here was deployed, no migration ran against any non-localhost database, and no Vercel setting was touched. Read "Deploy order" before applying anything.

## What shipped

| Item | What it does |
|---|---|
| Jobs queue | Table `jobs` (`kind`, optional unique `key`, `payload`, `status`, `run_after`, `attempts`, `max_attempts`, lease fields, `last_error`, `result`). `enqueue` with a key that exists is ignored, so every job is idempotent to create. A **drain** claims due jobs in **one statement** (`UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED)`), so two drains can never take the same job. A claim counts as an attempt; a handler that throws is retried after 30 s, 2 min, 10 min, 30 min and then marked `failed` at `max_attempts` with the error kept. A worker that died leaves a `running` row that another drain takes over after 10 minutes (the takeover is an attempt too, so a job that kills its worker every time still ends up failed). A handler can also ask to run again later (`{ again: seconds }`), which is not a failure. |
| Drain endpoint | `GET /api/cron/jobs` (Bearer `CRON_SECRET`, compared in constant time). On Vercel it **refuses unless `CRON_SECRET` is set and matches**; off Vercel an unset secret is allowed (local, tests). It enqueues today's retention job (key `retention:YYYY-MM-DD`, so once a day whoever asks first) and drains for up to 40 s. The existing daily `/api/cron/occurrences` also runs this tick after generating classes, so **`vercel.json` is unchanged (still two daily crons)**: Hobby's cron allowance and its once-a-day limit are respected without a third entry. |
| Drain right after a change | Daily is far too late for "today's class is cancelled". The actions that publish a change (single class changes, closures, bulk, announcements) call `kickDrain()`, which uses `after()` to drain once the response has gone out, and waits up to 20 s to retry a push that failed once. It does nothing when push is off, never throws and never delays the response. Anything it leaves is picked up by the next change, the daily tick, or the owner's **Run jobs now** button. An external free pinger (for example cron-job.org) hitting `/api/cron/jobs` with the `Authorization: Bearer <CRON_SECRET>` header every 5 minutes is an optional upgrade for tighter retries; the app does not need it. |
| Web push | Subscriptions per device (`push_subscriptions`, unique endpoint). Publishing a change, closure, bulk change or announcement enqueues **one push job per publication** in the same transaction as the change (key `push:<first event id>`; only when the VAPID variables are set, so a refused change leaves no job). The job creates one `push_deliveries` row per **(publication, device)** for the devices of everyone who has an unread row on those events, then sends. A bulk change that wrote 20 notices is one job, and a person with two notices in it gets **one** push saying "2 updates for you". The unique (group, device) row means a retry or a second drain never double-sends. A push is sent only to people who have not already opened the notice. |
| Delivery rules | Up to 3 attempts per delivery (`PUSH_MAX_ATTEMPTS`); a transient failure comes back after 15 s, then 90 s; after the third it is `failed` and the device's failure count goes up. HTTP **404 and 410 delete the device** (and its delivery rows). A device that fails for good 5 times in a row is removed by the nightly purge. Concurrency 10, batches of 200, stops at the drain's time budget and comes back for the rest. Payload is `{title, body (140 chars), url: "/inbox", tag}`. |
| Opt-in | `/inbox/alerts` (teachers, students, parents; `inbox.view`). Needs JavaScript (the browser push API), shows "Turn on alerts" / "Turn off", handles unsupported and blocked browsers (an iPhone must have the app on the Home Screen first). It is **404 when the VAPID variables are unset**, and the "Phone alerts" links on `/inbox` and at the foot of `/home` exist only when push is on. `/home` stays free of client script: it only gets one plain link. Endpoints `POST /api/push/subscribe` and `/unsubscribe` (JSON, same-origin, rate-limited, the session login only, own devices only). Subscriptions are accepted only for known push services (googleapis.com, mozilla.com, mozaws.net, windows.com, apple.com over https, no port or credentials), because the endpoint is a URL our server will POST to. At most 10 devices per login (newest kept); the same browser signing in as someone else takes the device over, so alerts follow the current login. |
| Service worker | `public/sw.js` gained `push` and `notificationclick` handlers (open the inbox). It still caches nothing but the offline page and icons. |
| Retention | One daily job, `retention`; see the table below. Deletes are chunked (20,000 rows per rule per pass, the job comes back for more until the drain's budget is used) and every rule is a plain `DELETE` of rows already past the cutoff, so a second run, or two at once, removes nothing more. |
| System page | `/system`, **owner only** (`system.view`): job counts by status, how overdue the oldest job is, the last 10 failed jobs with their error, last clean-up and rows removed, push state (devices, sent, waiting, given up), database size against the 500 MB budget (green, amber from 50%, red from 70%), the 12 biggest tables, the retention rules in words, and a **Run jobs now** button (`POST /api/system/run`, owner only). |

## Retention

Cutoffs are in `RETENTION` (`src/server/retention.ts`); the page text comes from the same object.

| Table | Rule | Why |
|---|---|---|
| `notification_recipients` | Opened: removed once its **event** is 90 days old. Not opened: 180 days. | The big one (about 350 bytes a row; 1,000,000 rows measured at 380 MB with indexes). Judged by the event's age, because the event and its rows are created in one transaction and the delete can then use the existing `event_id` index instead of a fifth index on a 10-million-row table. |
| `notification_events` | Removed once 90+ days old **and** no recipient rows are left. | Keeps "Sent notices" consistent; an event never disappears while someone can still see it. |
| `audit_log` | Only these actions, after 365 days: `auth.login`, `auth.login_failed`, `auth.login_locked`, `auth.account_locked`, `auth.logout`, `attendance.save`, `attempt.start`, `notification.whatsapp`. **Every other row stays forever.** | An allowlist of noise, not an age rule, because the audit log is the record behind fee, refund, cash-close, enrolment and schedule questions. |
| `content_access_log` | 90 days | ERP-STUDY 4.1: 250-400 MB a year at 10,000 students. The per-file view counts on the content screen therefore become a **rolling 90-day** figure. |
| `ai_calls` | 365 days | Pseudonymised prompt log; the rate limit looks back one hour only. |
| `user_sessions` | 30 days | A sign-in cookie lasts 12 hours, so a row this old can never be used again. |
| `push_deliveries` | 14 days (any state) | Delivery bookkeeping. |
| `push_subscriptions` | When the push service says the device is gone (404/410), or after 5 failed pushes in a row. | Dead devices. A good device is never purged by age. |
| `jobs` | `done` after 7 days, `failed` after 30. `queued` and `running` never. | The queue itself. |

**Never purged, on purpose:** payments, refunds, fee plans and instalments, cash closes, students, users, enrolments, attendance (sheets, exceptions, monthly summary), the timetable (occurrences, exceptions, closures, bulk changes: attendance and the audit trail point at them), announcements, questions, tests, attempts and answers, content items, and the audit rows not on the allowlist. A test runs the whole purge 20 years ahead and checks that the row count of each of those tables is unchanged.

**The old attendance tables are left in place.** `docs/PHASE-D.md` says `attendance_sessions` and `attendance_marks` "are dead weight until a later phase drops them, **after the owner confirms the cut-over**", and `backfill-attendance.ts` still reads them for sheets marked by old code during the deploy gap. That confirmation has not happened (phase D is not even deployed), so this phase does not drop them. Once the owner confirms, a later migration can drop them (they hold history, so take a backup first).

## Decisions worth knowing

- **The every-branch announcement fan-out stays in its own transaction; it is not moved onto the queue.** Measured 0.7-1 s for 17,500 rows (SCALE-E). Moving it would mean the notice is created before its recipients exist, so a family opens the app, finds the notice on the home screen but not in the inbox, or the owner sees "0 not yet informed" for a notice nobody was told about, and every reader and the WhatsApp list would have to learn about a "being prepared" state. The code that fans out is idempotent, so a chunked job would be possible, but it adds partial states for a one-click, rare action that already finishes. If an owner ever posts every-branch notices at a scale where 1 s is too long, the place to change is `notifyAnnouncement`: write the event and a job in the transaction, and have the job run the same two `INSERT ... SELECT` statements per branch.
- **One job per publication, with the events in the payload,** not one per event. It is what makes a bulk change (one event per batch, phase C) push once per device, and the first event's id gives the job a key that is unique per publication, so an undo (a second publication under the same bulk id) pushes too.
- **Push is optional and off by default.** Without the three VAPID variables nothing is enqueued and the UI is hidden; the inbox and WhatsApp work exactly as in phase E. Turning it on later does not push old notices (jobs were never enqueued for them).
- **Dead code paths cannot send twice:** claim is one statement, the delivery row is unique per (publication, device), and every job's side effects are checked in tests by running it twice.
- **`CRON_SECRET` becomes mandatory for the drain on Vercel.** The keep-alive route still accepts requests when it is unset (it only counts branches); the drain sends messages and deletes rows, so it fails closed. The live project already has the secret (see `docs/BUGHUNT-1.md`); check, do not assume.
- **`rows.ts` is a leaf module** (it holds `rowsOf`). Jobs, push and retention imported it from `schedule-group.ts`, which created an import cycle through `occurrences` and `notifications` and broke `next build`; it is why the unit tests passed and the first build failed.

## Migration 0011 (additive)

New: enum `job_status`; tables `jobs`, `push_subscriptions` (FK to `users`, cascade), `push_deliveries` (FK to `push_subscriptions`, cascade); their indexes and unique constraints. Nothing is dropped, renamed, changed or backfilled; no new index on existing tables. The old code keeps working on a migrated database.

## Environment variables

| Variable | Needed for | Notes |
|---|---|---|
| `CRON_SECRET` | The job drain (`/api/cron/jobs`, and the daily tick inside `/api/cron/occurrences`) on Vercel | Any long random string. Vercel sends it as `Authorization: Bearer ...` to its crons by itself. Without it on Vercel the drain answers 401 and the **retention job never runs** (the System page's last clean-up would say "never"). |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Web push | Generate **once** with `npx web-push generate-vapid-keys`; it prints a public and a private key. Keep the private key secret (it is not in the repository, tests use throw-away values). Changing the pair later makes every existing subscription useless: people must turn alerts on again. |
| `VAPID_SUBJECT` | Web push | A contact the push services can reach: `mailto:owner@example.com` or the site URL (`https://...`). |

Set them in Vercel > Project > Settings > Environment Variables (Production), then redeploy. With any of the three missing, push is off and the opt-in is hidden.

## Deploy order

This extends `docs/PHASE-C.md` (which extends E and D). Nothing below has been run against the live database. The owner (or someone with the production connection string) does this, in this order:

1. **Take a backup** (the Backup page, or `pg_dump`). Everything is additive, but it is the live data.
2. **Apply migrations 0006 to 0011 before the new code goes live**: `MIGRATE_DATABASE_URL=<non-pooling Supabase URL> npm run db:migrate`. It applies whatever is pending, in order, in one run (0006 A, 0007 B, 0008 D, 0009 E, 0010 C, **0011 F: jobs and push tables**). All additive, so the code that is live now keeps working.
3. **Set the environment variables** (above): confirm `CRON_SECRET` exists; add `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` if you want phone alerts now (they can also be added later; push simply stays off until then).
4. **Deploy** (`vercel deploy --prod --yes`). **Do not deploy phase F code without migration 0011**: publishing a change only touches the `jobs` table when push is on, but the System page, the daily tick and the purge read the new tables, and the daily cron would answer 503.
5. **Catch up stragglers** for phase D exactly as before (`scripts/backfill-attendance.ts`, only if someone marked attendance with the old code between steps 2 and 4).
6. **Live checks.** The phase D, E and C lists first. Then phase F:
   1. As the owner open **System**: database size, job queue (all zeros is normal), "Phone alerts: On" if you set the keys. Press **Run jobs now**: "Ran 1 job" (today's retention), and the last clean-up line shows today.
   2. Check **Vercel > Cron Jobs** still lists the two daily crons and that the last `occurrences` run was 200 (it now also drains).
   3. If push is on: sign in on a phone as a student, open **Phone alerts** (a link at the foot of `/home` and on `/inbox`), press **Turn on alerts**, allow notifications. As the owner post an announcement to that student's batch: the phone shows a notification within seconds; tapping it opens `/inbox`. On the System page "Sent" has gone up by one.
   4. Cancel and undo a class (phase B) and check one alert per change, not per class. Turn alerts off again from the same page if it was a test.
7. **Retention is now live.** The first run after deploy deletes nothing (no row is old yet; phase E rows are younger than 90 days). Look at the System page monthly; the upgrade triggers in `docs/ERP-STUDY.md` 4.2 stand (350 MB, a paying branch, 1,500 daily users).

Rollback: redeploy the previous code. The new tables stay (unused, harmless); queued push jobs simply sit there (they are purged after 7 days once finished; unfinished ones can be deleted by hand). Removing the three VAPID variables switches push off without a deploy of old code.

## Tests

| Suite | Result |
|---|---|
| Unit, PGlite (`npm test`) | 375 passed, 14 skipped (the real-Postgres ones). New `tests/unit/phase-f.test.ts` (32): enqueue idempotency; claim marks running and counts the attempt; a future job waits; lease takeover; retry delays and the failure cap with the error kept; "again" is not a failure; unknown kind fails without looping; a finished job never reruns; endpoint validation (SSRF-style hosts, ports, credentials) and key validation; one row per device, takeover by another login, own-device removal, 10-device cap; push off without the variables; a change enqueues exactly one job in its transaction (none when push is off or the change is refused); one push per device for a closure, an announcement and a class change, a second drain sends nothing; a bulk change that wrote two notices sends one push per device saying "2 updates for you"; already-read notices are not pushed; 404 and 410 remove the device; a failing push is tried exactly 3 times and the good device is pushed once; a throwing transport is a failed attempt, not a crashed job; retention: opened 90 / unread 180 days exactly, events only when empty and old, twice changes nothing, chunking, audit allowlist (money rows stay), 20 years ahead leaves every protected table untouched, logs, sessions, push records, dead devices, jobs; daily tick runs once a day; system overview; route permissions. |
| Unit with real Postgres 16 (`TEST_PG_URL`, local Docker, removed afterwards) | 389 passed, 0 skipped. New in `pg-concurrency.test.ts`: ten simultaneous enqueues of one key leave one job; **8 simultaneous drains over 60 jobs run each job body exactly once** (all `done`, `attempts = 1`); a push job drained by 6 workers at once pushes each of 5 devices exactly once; three retention runs racing over the same expired rows are safe and finish. |
| e2e, local production build, 1 worker | Full run: 85 passed, 17 skipped (screenshot, live-only and the 2 push-on specs), 0 failed (was 82 passed, 15 skipped before this phase). With the push-on specs enabled (see below) the phase F file runs 5 of 5 green. New `tests/e2e/phasef.spec.ts`: owner System page and Run jobs now (a second press runs nothing), owner-only access and refused endpoints for everyone else; push off: no button on `/home` or `/inbox`, the page is a 404, the endpoint refuses; push on (`E2E_VAPID=1` and the server started with VAPID keys): the link on `/home` and `/inbox`, the opt-in page, subscription validation, add and remove, staff and anonymous refused. |
| `tsc --noEmit`, eslint | clean (0 errors). |

To run the push-on e2e specs: `K=$(node -e 'const w=require("web-push");const k=w.generateVAPIDKeys();console.log(k.publicKey+" "+k.privateKey)')`, export `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT=mailto:test@example.com` and `E2E_VAPID=1`, then `npx playwright test tests/e2e/phasef.spec.ts`. The real push service is never contacted by any test: the transport is mocked in unit tests, and the e2e specs post fake subscriptions only.

## Scale (measured on local Postgres 16, 1,050,000 recipient rows)

60 events of 17,500 rows each (40 of them 200 days old, half of the rows opened): the table with its four indexes is **380 MB**, so one million rows is most of the free database; this is why retention is mandatory. One chunk of the purge (20,000 rows) takes **about 0.3 s**; the remaining 660,000 expired rows went in 9 s of chunks; deleting the 40 emptied events 2 s; a run with nothing to purge **5 ms**. So the nightly job fits easily inside one drain, and a first run after a long gap simply takes several passes (the job asks to come back). Nothing in the push path scales with the recipient count: it scales with the number of devices.

## Open items

- **Retries between triggers.** On Hobby the only automatic triggers are the daily cron and the next change. A push that fails is retried straight away by the kick (15 s, 90 s) while that function instance lives; if it still fails it waits for the next trigger, or the owner's Run jobs now, or an optional external pinger. Delivery attempts are capped at 3 either way, so nothing loops.
- **No per-person preferences** (quiet hours, mute a child) and no push for fee reminders or test results; only the notification centre's events push.
- **Parents and a shared phone.** Devices follow whoever last turned alerts on in that browser; the notice text is shown on the lock screen like any notification.
- **iPhone** needs the app added to the Home Screen before the browser offers push; the page says so.
- **Old attendance tables** are not dropped (see above).
- **Content view counts are now a rolling 90 days.** If the owner wants lifetime counts, aggregate before purging (not built).
- **Admins have no inbox and no push** (phase E's open item stands).
- Phase A to E open items stand (see their documents). G to K are still open.
