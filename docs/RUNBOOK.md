# RUNBOOK

How to take Gaurav Classes from the demo to a real, running system, how to look after it, and what to do when something breaks. Written for the person who deploys it (Shubh) and for whoever helps later.

Commands are shown for a terminal opened in the repository folder. On Windows PowerShell, set a variable with `$env:NAME = "value"`; on a Mac or Linux shell use `NAME=value command`.

## 1. What runs where

| Piece | Where | Cost |
|---|---|---|
| The app | Vercel project `gaurav-classes` (region `bom1`), deployed from GitHub `main` | Hobby is free but non-commercial. Move to Vercel Pro before real fee collection (see SPEC section 2). |
| Database | Supabase Postgres, created from Vercel > Storage | Free tier: 500 MB, pauses after 7 idle days. The daily keep-alive cron prevents the pause. |
| Files (notes, DPPs) | Cloudflare R2 (optional) | Free tier 10 GB |
| Videos | YouTube unlisted links, nothing stored here | Free |
| AI helpers (optional) | Any OpenAI-compatible endpoint | Whatever that service charges; off by default |

With no database variables set, a local or preview build runs in **demo mode** on an in-memory database with fictional data. https://gaurav-classes.vercel.app now runs on a real Supabase Postgres loaded with that fictional data; a Vercel production build deliberately has no demo database inside it (smaller, faster functions) and answers with an error if `DATABASE_URL` is missing.

## 2. Go-live, step by step

### 2.1 Create the database

1. Vercel dashboard > the `gaurav-classes` project > **Storage** > **Create database** > **Supabase**. Choose the Mumbai region if offered. Connect it to the project for Production (and Preview if you want).
2. Vercel adds `POSTGRES_URL` (pooled) and `POSTGRES_URL_NON_POOLING` (direct) to the project. The app reads `DATABASE_URL`, else `POSTGRES_URL`.

### 2.2 Set the secrets

In Vercel > Settings > Environment Variables (Production):

| Variable | Value |
|---|---|
| `AUTH_SECRET` | Required. 32+ random characters. Generate with `node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"`. Changing it signs everyone out. |
| `CRON_SECRET` | **Required in production.** Any long random string (16+ characters). Vercel sends it as a Bearer token on every cron call. All three cron routes (`/api/cron/keepalive`, `/occurrences`, `/jobs`) refuse every call when it is missing, so without it class generation, retention and push retries silently stop. `npm run release:check` fails when it is not set. |

Never put real secrets in the repository.

### 2.3 Create the tables

Pull the variables to your machine and run the migration against the **direct** URL:

```
vercel env pull .env.production.local --environment=production
npx tsx --env-file=.env.production.local scripts/migrate.ts
```

It first runs the read-only identity preflight (`npm run db:preflight`; it refuses to write unless `RELEASE_EXPECTED_DB_ID` and both database URLs match, see section 4, "Release order"), prints `migrations applied`, then re-applies the Supabase Data API lock-down and verifies it. The lock-down is part of the versioned migrations (0022) and is re-applied after every run, so tables added by later migrations are covered too: row level security is on for every table, and `anon` / `authenticated` hold no table, sequence or function privileges and no default privileges. **The command exits with an error if anything is still open: do not deploy until it passes.** It is safe to run again after every release.

Read-only checks an operator can run any time (against production, after a restore, after a Supabase dashboard change). They change nothing:

```
npx tsx --env-file=.env.production.local scripts/check-data-api.ts   # npm run db:check-api: exit 1 when anon/authenticated can reach anything or RLS is off
npx tsx --env-file=.env.production.local scripts/check-release.ts    # npm run release:check: the above plus AUTH_SECRET and CRON_SECRET
```

Also, in Supabase > Project Settings > API, remove `public` from the exposed schemas (or turn the Data API off): the app talks to Postgres directly and never needs it.

Demo data is never loaded automatically. If you want the fictional demo data and demo logins (password `Demo@1234`) in the real database, for example to try the system before real use, ask for it explicitly:

```
npx tsx --env-file=.env.production.local scripts/seed-demo.ts     # same as: npm run db:seed-demo
```

It is idempotent (a second run changes nothing) and refuses to run if the database has any real (non-demo) user, so run it **before** `admin:create`, and never on a database with real families. Demo users cannot be told apart from real ones afterwards except by their `@demo.gauravclasses.test` email, so use a separate database for demos.

### 2.4 Create the owner account

```
$env:ADMIN_NAME = "Owner Name"
$env:ADMIN_PHONE = "98XXXXXXXX"
$env:ADMIN_PASSWORD = "a long password, 8+ characters"
npx tsx --env-file=.env.production.local scripts/create-super-admin.ts     # same as: npm run admin:create
```

(`ADMIN_EMAIL` is optional.) Run it again with the same phone number to set a new password for the owner; that is also the way back in if the owner is locked out or after a restore. It never touches an account that is not a super admin.

Clear the variables afterwards (`Remove-Item Env:ADMIN_PASSWORD`).

### 2.5 Redeploy and check

Redeploy from Vercel (or push to `main`). Then:

- `/api/health` answers `{"ok":true,"db":"postgres"}`. If it says `"db":"demo"` or `"demo-fallback"` the app is not talking to your database; see section 5.
- Sign in as the owner. The red **DEMO DATA** badge must not appear.
- Open the Centre page and fill in the centre's details (R7: the system runs one centre, Namak Factory), then create the programmes and subjects, then staff, batches, fee plans. Set the centre's UPI ID so receipts and the collect screen show a working QR.
- Vercel > Settings > Cron Jobs shows `/api/cron/keepalive` and `/api/cron/occurrences`, each once a day (the second generates the next four weeks of classes; pages also generate what they need, so a missed run loses nothing).

### 2.6 Files on Cloudflare R2 (optional)

Without R2, PDF uploads are switched off (teachers can still add links and YouTube videos). To enable them, create an R2 bucket and an API token with read and write on that bucket, then set:

`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`

All four must be set. Students then open files through 10-minute signed links. Note: R2 has not been exercised against a live bucket yet (only against AWS's published signing test vector), so upload and open one PDF as the first check after setting it up. R2 files are **not** part of the backup zip (section 4).

### 2.7 AI helpers (optional)

They are off until the owner or a centre admin switches them on (AI settings). To connect a real model set all three:

`AI_BASE_URL` (an OpenAI-compatible `/chat/completions` base), `AI_API_KEY`, `AI_MODEL`

In production also set `AI_ALLOWED_ORIGINS`: the exact https origin(s) of the model endpoint, comma separated, no path and no trailing slash (for OpenCode: `https://opencode.ai`). Without it, or with a different origin, real AI stays offline by design. `npm run release:check` verifies the allowlist, the provider key, the model and the header before you promote.

Optional: `AI_EXTRA_HEADERS`, a JSON object of extra request headers. OpenCode Go (`https://opencode.ai/zen/go/v1`, model `deepseek-v4.1-flash`) needs `{"x-opencode-session":"gaurav-classes-{feature}"}`; `{feature}` is replaced by the AI feature name (`assistant`, `test_generator`, and the fee-reminder and MCQ helpers each send their own), for completions and for the reachability probe. The probe counts only a 2xx answer from `/models` as up, so a wrong key or missing header shows as offline instead of passing and failing later. After setting it, run one real completion per enabled feature on synthetic data before opening to families. Names that would replace authentication (Authorization, Cookie, Content-Type, Host and similar) are refused, and values are never logged.

With none set the demo provider answers with canned text. If only some are set, the AI screens show a clear error. A person is limited to 40 AI requests per hour.

### 2.8 Before real families use it

- Decide hosting: Vercel Hobby is non-commercial.
- Change nothing else: students and parents are created by staff (Students > a student > Student login / Parent login), or approved from the public admission form.
- Do a full backup (section 4) and keep a copy off the laptop.

## 3. Day to day

- **New student from the public form:** Admissions > Approve (enrols in the requested batch) > open the student > **Student login**: set a first password and tell the family. The student signs in with their own mobile number. A parent login is created from the same page.
- **A student forgot the password:** the student page > **Reset password**. It also unlocks the account and signs them out everywhere.
- **Staff forgot the password:** Staff > the person > Reset password.
- **A day's cash was closed wrongly:** only the owner can open Fees > Daily cash close, pick the day and **Reopen day** (a reason is required and goes to the audit log). Then payments can be dated on that day again; close it again once it is counted.
- **A class is cancelled, moved or covered by someone else:** Timetable > pick the day > **Change** on that class (Cancel, Move, Change room, Substitute teacher) or **Add an extra class**. Students and parents see it on their home screen at once. Wrong click: Timetable > Recent changes > **Undo** (newest change on that class first). A class whose attendance is already marked, or that is in the past, cannot be changed.
- **Lists are paged:** Students, Batches, Payments, Dues and a batch's roster show 30 at a time; use the search box (name or phone) and Next page. Totals above the list cover everything that matches.
- **Wrong question in the bank or a draft test:** question bank > pencil icon; test page > Edit draft (only while it is a draft and nobody has started it). Tests already built keep their own copy of a question.

## 4. Backups and restore

**Take one weekly** (and before any risky change): sign in as the owner > **Backup** > Download backup. You get `gaurav-classes-backup-YYYY-MM-DD.zip` with every table as JSON (for restore) and CSV (for Excel). It deliberately leaves out password hashes and login sessions, and it does not contain R2 files. It holds personal details of students and parents: store it privately.

Also use Supabase's own dashboard backups if your plan has them; this export is the portable copy.

**Restore into a clean database** (a new Supabase project, or after wiping the old one):

1. Point the environment at the empty database (`vercel env pull`, or set `MIGRATE_DATABASE_URL`).
2. `npx tsx --env-file=.env.production.local scripts/migrate.ts` (it first runs the identity preflight, so `RELEASE_EXPECTED_DB_ID` must be set to the NEW database's `<system_identifier>/<database>` and `DATABASE_URL` must point at it too; see section 4, "Release order")
3. `npx tsx --env-file=.env.production.local scripts/restore-backup.ts path/to/backup.zip` (same as `npm run db:restore -- path/to/backup.zip`). It refuses a database that already has users or branches, and writes everything in one transaction, so a failure leaves nothing half-restored.
4. Set the owner's password: run the section 2.4 command with the owner's number. Nobody can sign in until their password is set; reset staff and students from the app.
5. Redeploy with the new database variables and check `/api/health`.

This restore path is covered by an automated test (export, restore into an empty database, row-for-row comparison) and was also run against a real Postgres.

### Migrating and rolling back (R7 single-centre merge, R9, and any later migration)

The app zip above is **not** enough to roll back: it has no password hashes or sessions (credentials need reissuing), no uploaded files, and each table is read separately, so a copy taken while people are working can disagree with itself (ledger vs summaries). Recovery is built on a database dump or the provider's point-in-time restore.

**Run the migration once, in a quiet window.** `scripts/migrate.ts` takes a database-wide advisory lock (a second runner stops with a clear message instead of replaying the same work), sets `lock_timeout` (5 s) and `statement_timeout` (120 s) on its session (`MIGRATE_LOCK_TIMEOUT_MS`, `MIGRATE_STATEMENT_TIMEOUT_MS` change them), and applies each pending migration in its own short transaction. A timeout means a payment or a long read held a table: wait for quiet and run again; migrations already applied stay applied. Use a direct or session-pooler connection (not a transaction pooler), and rehearse the wall time on a restored copy first.

**Who must own the tables.** The Data API lockdown (RLS on every table, no grants for `anon`/`authenticated`) can only change objects the migration role owns or is a member of the owner of. On Supabase run migrations as `postgres`. A table owned by another role (or default privileges set by `supabase_admin`) is skipped with a warning naming it, and `npm run db:check-api` / `migrate.ts` then fail with the owner's name and the exact command the owner must run. Do not deploy until it passes.

**Release order: preflight, then migrate, then the two checks.** Load one protected production env file and run, in this order:
1. `npm run db:preflight` (same as `npx tsx --env-file=.env.production.local scripts/preflight.ts`): read-only, two SELECTs per URL, works on a database still at ledger 0021. It compares BOTH actual connections (the migration URL and the runtime `DATABASE_URL`/`POSTGRES_URL`) with `RELEASE_EXPECTED_DB_ID`. A missing pin, a missing URL, an unreadable identity or any mismatch exits 1 and nothing is written. If the role cannot run `pg_control_system()` the preflight fails closed and says so: grant that role EXECUTE on it (or use a role that can) rather than skipping the check.
2. `npx tsx --env-file=.env.production.local scripts/migrate.ts` (`npm run db:migrate`). It runs the same preflight first and refuses to touch the database if it fails.
3. `npx tsx --env-file=.env.production.local scripts/check-data-api.ts` (`npm run db:check-api`): zero ACL violations.
4. `npx tsx --env-file=.env.production.local scripts/check-release.ts` (`npm run release:check`): one matching hash per ledger entry through 0025.

Environment for the release procedure: `MIGRATE_DATABASE_URL` (preferred) or `POSTGRES_URL_NON_POOLING`, the owner role's direct or session URL; `DATABASE_URL` or `POSTGRES_URL`, the deployed runtime URL; `RELEASE_EXPECTED_DB_ID=<system_identifier>/<database>`, recorded independently of these URLs (in the Supabase SQL editor: `select system_identifier::text || '/' || current_database() from pg_control_system();`); `AUTH_SECRET` (32+ characters); `CRON_SECRET` (16+). Optional: `MIGRATE_LOCK_TIMEOUT_MS` (5000), `MIGRATE_STATEMENT_TIMEOUT_MS` (120000), `CHECK_DATABASE_URL` (leave unset so the ACL check uses the migration URL). When AI is being enabled also set `RELEASE_REQUIRE_AI=1`, `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL` (or `AI_AGENT_MODEL`), `AI_ALLOWED_ORIGINS` and `AI_EXTRA_HEADERS` where the provider needs it. Clear stale exports of these variables in the shell first, so the env file is what is used.

**Before the migration:**
1. Stop writes (maintenance, pause the cron jobs) and take a restorable copy: the provider's point-in-time backup or snapshot, and `pg_dump --format=custom --no-owner --file=pre-migration.dump "$MIGRATE_DATABASE_URL"` from a direct connection. Keep a copy of the R2 bucket (files are not in the dump).
2. Rehearse: restore the dump into a scratch database, run the migration there, run `npm run release:check` against it, open the app against it.

**Roll back into a CLEAN target, never in place.** `pg_restore --clean` only drops objects that exist in the old archive. Objects added by the R9 migrations (`ai_user_state`, `auth_throttle`, `ai_jobs`, the receipt trigger and functions, the `r9_rls_on_new_tables` event trigger, new columns and indexes) are not in that list, so they stay behind, and `ai_jobs` holds a foreign key to `branches`, which can make an in-place restore fail half-way. Instead:
1. Keep writes stopped. Create a **new** database (or a Supabase branch or point-in-time restore into a new project) with the same roles and extensions.
2. Restore: `pg_restore --exit-on-error --single-transaction --no-owner --dbname=<new-database-url> pre-migration.dump`, as the intended owner, then check owner, roles, ACLs and extensions.
3. Point **both** the runtime URL (`DATABASE_URL`) and the migration URL at the new database, and redeploy the previous commit (or use Instant Rollback if it keeps the new URLs). Run `npm run db:check-api`, check `/api/health`, the five role homes, storage and cron, and only then reopen writes.
4. Anything written after the dump is lost; preserve and reconcile those writes before switching. If you must keep the migrated schema and roll back only the code, leave family notices and report exports closed: the old code ignores the frozen audiences and the export scope snapshot.
5. If you have no clean target and must restore in place, first drop the R9-only objects explicitly (in this order): `drop event trigger if exists r9_rls_on_new_tables; drop function if exists public.r9_rls_on_new_tables(); drop table if exists ai_jobs, ai_user_state, auth_throttle;` plus the receipt trigger and the R9 columns, then restore. Prefer the clean-target route.

**Release gate.** `npm run release:check` (with the production env, under maintenance, before promoting) checks the secrets, that the **runtime** URL and the migration URL are the same database, that the ledger reaches migration 0025 with this checkout's hashes, that the runtime role can use every table (including `auth_throttle`, `ai_user_state`, `ai_jobs`), the Data API lockdown, and the AI settings. `/api/health` also fails (503) when those tables are unreadable or the ledger is shorter than the build.

Migration 0021 (single centre) keeps every old branch as an inactive row and writes a `centre.merge` audit row per merge, and 0024 keeps each receipt's issued label and the audience of pre-merge notices, but neither can un-merge branch ownership by itself: use the dump.

## 5. When something breaks

| Symptom | Likely cause | What to do |
|---|---|---|
| Pages fail with the "Something went wrong" page and `/api/health` answers 503 | The database cannot be reached (production never falls back to demo data any more; each request tries again). | Check Supabase (it may be paused: open the project and press Restore) and the Vercel env vars, then redeploy if you changed any. |
| Everyone gets "Something went wrong" | Database down or a bad release | Vercel > Deployments: check the latest runtime logs; if the last deploy is the cause use **Instant Rollback** to the previous one. |
| Supabase project paused | Seven idle days passed and the cron did not run | Restore it in the Supabase dashboard; check that Vercel > Cron Jobs shows the keep-alive and that `CRON_SECRET` (if set) matches. |
| The owner cannot sign in | Wrong password or locked (5 wrong passwords lock for 15 minutes) | Wait 15 minutes, or run `npm run admin:create` with the owner's number to set a new password (this clears the lock). |
| A staff member or student is locked out | Same | Staff or student page > Reset password. |
| "Too many requests" messages | Rate limits (sign-in 10 wrong tries per account and 20 per address, admission form 6 an hour per address, uploads 20 per 10 minutes, ordinary staff actions 240 a minute) | Wait the number of seconds shown. Limits are per server instance and reset on a restart. |
| A PDF will not open | R2 variables missing or wrong, or the link expired (10 minutes) | Open the item again for a fresh link; check the four `R2_*` variables. |
| A test shows no results to students | By design: results appear only after the teacher publishes them, and only once the window has closed | Teacher: test page > Publish results. |
| Attendance, fees or reports look wrong after a restore | Restore copies rows exactly; check the date | Compare with the CSVs in the backup zip. |
| A deploy fails in CI | Lint, type, unit, migration, build or e2e step | `gh run list` then `gh run view <id> --log-failed`. Production is only updated from `main`, so a red CI run on a branch never reaches users. |

Useful commands:

```
curl https://<site>/api/health            # app and database mode
curl -i https://<site>/api/cron/keepalive  # 401 without the secret when CRON_SECRET is set; with it: {"ok":true,...}
gh run list --limit 5                      # CI status
vercel logs <deployment-url>               # runtime logs
```

## 6. Release routine

1. Work on `main` in small commits; CI (`.github/workflows/ci.yml`) runs lint, typecheck, unit tests (including real-Postgres concurrency tests), the migration against a real Postgres, the build and the Playwright suite.
2. Vercel deploys `main` automatically. If a release adds a migration, run `scripts/migrate.ts` (section 2.3) against production **before** or right after the deploy.
3. After the deploy: `/api/health`, sign in, open Dashboard, Students and Fees.
