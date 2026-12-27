# Gaurav Classes

Coaching-centre management system for **Gaurav Classes, Namak Factory, Kanpur** (a single centre since R7; see `docs/R7-SINGLE-BRANCH.md`). Product spec and plan live in `docs/` (`SPEC.md`, `BUILD-PLAN.md`, `QUESTIONS-FOR-SHUBH.md`).

**Status:** phases 0-11 done (the doubt assistant is not built): scaffold, CI, deploy, auth, roles, branches, staff, audit log, admin shell (phases 0-1); programmes, subjects, batches, students, public admission requests, enrolments (phase 2); fee plans, instalments, payments, UPI QR, printable receipts, dues, refunds, daily cash close (phase 3); attendance, monthly attendance %, low-attendance flag, weekly timetable with clash detection (phase 4); content library with YouTube and signed-URL file storage, publish/schedule, progress and resume, access log, watermarked player (phase 5); question bank, timed tests with negative marking, ranks and topic analysis, CSV import (phase 6); student and parent phone app, installable PWA (phase 7); announcements by scope, WhatsApp share lists, student notes with moderation, collections/dues/attendance reports with CSV (phase 8); AI layer with per-branch switches, fee-reminder drafts and MCQ drafts behind a provider interface (phase 9). **The whole app is English only** (decision of 2026-12-02: no language toggle, no Hindi catalogue).

## Live demo

- URL: https://gaurav-classes.vercel.app (Vercel Hobby, region bom1, deployed from this repo)
- Health check: `/api/health`
- Data: a real Supabase Postgres (Mumbai, free plan; `/api/health` says `"db":"postgres"`) loaded with the **fictional** demo data below. Demo mode (an in-memory PGlite database) still exists for local development, CI and previews without a database; a Vercel **production** build does not bundle it, and a production instance with an unreachable or missing database fails the request instead of quietly serving throw-away demo data (`DEMO_FALLBACK=1`, at build and run time, brings the old behaviour back).

### Demo logins (shared password `Demo@1234`)

| Role | Mobile | Email |
|---|---|---|
| Super admin | 9000000001 | owner@demo.gauravclasses.test |
| Centre admin | 9000000002 | admin.geeta@demo.gauravclasses.test |
| Centre admin (second login) | 9000000003 | admin.kalyanpur@demo.gauravclasses.test |
| Teacher, Geeta Nagar | 9000000011 | teacher.math@demo.gauravclasses.test |
| Student (Geeta Nagar) | 9000000021 | student@demo.gauravclasses.test |
| Student (Kalyanpur) | 9000000022 | student2@demo.gauravclasses.test |
| Parent of the Geeta Nagar student | 9000000031 | parent@demo.gauravclasses.test |
| Parent of the Kalyanpur student | 9000000032 | parent2@demo.gauravclasses.test |

Sign in with the mobile number or the email. The login page in demo mode has one-tap buttons that fill the form.

## Public admission form

`/register` needs no sign-in. A parent optionally picks a batch and sends a request; it is rate limited per IP and has a honeypot field. Nothing becomes a student until a branch admin approves it from **Admissions**, which creates the student and enrols them in the requested batch in one transaction. If the phone number already belongs to a student the admin can see, the inbox warns and offers to link the request to that student instead of creating a duplicate.

## Stack

Next.js 16 (App Router) + React 19, Tailwind 4, Drizzle ORM on Postgres, jose JWT sessions + bcryptjs, zod, Vitest + Playwright. Same conventions as `myra-clinic-ms`.

## Scripts

```
npm run dev          # local dev server (demo mode if no DATABASE_URL)
npm run build        # embeds migrations, then next build
npm run lint | typecheck | test | test:e2e
npm run db:generate  # drizzle-kit generate + embed migrations
npm run db:migrate   # apply drizzle/ to DATABASE_URL (or MIGRATE_DATABASE_URL)
npm run db:seed-demo # on request only: load the fictional demo data and logins into a real database (idempotent; refuses if real users exist)
npm run admin:create # first super admin in a real database (ADMIN_NAME, ADMIN_PHONE, ADMIN_PASSWORD env); run again to reset the owner's password
npm run db:restore -- backup.zip   # restore a Backup zip into an empty, migrated database
```

E2E uses 1 worker and starts the production build on port 3217. Against a deployed URL: `E2E_BASE_URL=https://... npx playwright test`. Screenshots: `SHOTS=1 npx playwright test screenshots` (writes `docs/screenshots/`).

## Environment

| Variable | Purpose |
|---|---|
| `AUTH_SECRET` | Required in production, 32+ chars. Signs session cookies. |
| `DATABASE_URL` / `POSTGRES_URL` | Pooled Postgres URL (Supabase pooler). Unset = demo mode. |
| `MIGRATE_DATABASE_URL` / `POSTGRES_URL_NON_POOLING` | Direct URL used by `db:migrate`. |
| `CRON_SECRET` | Optional but recommended. When set, `/api/cron/keepalive` (the daily Vercel Cron) only answers a request carrying it, which Vercel adds by itself. **Required on Vercel for the job drain** (`/api/cron/jobs`, push delivery and retention; see `docs/PHASE-F.md`). |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Optional. All three set = phone alerts (web push) are on; any missing = off and hidden. Generate the pair once with `npx web-push generate-vapid-keys`; the subject is `mailto:you@example.com`. |
| `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL` | All three set = an OpenAI-compatible model writes the AI drafts; none set = the built-in demo provider. Production: OpenCode Go, `https://opencode.ai/zen/go/v1`, model `deepseek-v4.1-flash`. |
| `AI_EXTRA_HEADERS` | Optional JSON object of extra request headers, e.g. `{"x-opencode-session":"gaurav-classes-{feature}"}` (OpenCode Go requires `x-opencode-session`; `{feature}` becomes the AI feature name). Header names that would override authentication are refused; values are never logged. |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | Cloudflare R2 (S3 API) for notes/DPP PDFs. All four set = new uploads go to R2 and students get 10-minute presigned links. Unset = the in-memory demo file store (demo mode only). No R2 account exists yet, so the R2 path is covered by a signing test against AWS's published example, not by a live bucket. |

## Moving off demo mode

Full steps, with the commands, are in [`docs/RUNBOOK.md`](docs/RUNBOOK.md). In short:

1. In Vercel, open the project, Storage, create a Supabase (Postgres) database. Vercel injects `POSTGRES_URL` and `POSTGRES_URL_NON_POOLING`. Set `AUTH_SECRET` (and `CRON_SECRET`).
2. Run `npm run db:migrate` once against the non-pooling URL.
3. Run `npm run admin:create` to create the owner. Demo seed data is never loaded into a real database.
4. Optionally set the `R2_*` and `AI_*` variables, then redeploy and check `/api/health` says `"db":"postgres"`.

## Access model (phase 1)

- Roles: owner (`super_admin`), centre admin (`branch_admin` in the database), teacher, student, parent. Permission matrix and route rules are in `src/lib/permissions.ts`.
- Every data-access function takes a `Scope` (`src/server/scope.ts`). The product is a single centre now (one active branch, "Namak Factory"), so every user resolves to that one branch; the isolation engine is kept. Centre admins can manage teachers; only the owner edits the centre details (`/centre`).
- Login accepts mobile or email; 5 wrong passwords lock the account for 15 minutes; IP and identifier rate limits sit on top. Deactivating a person or resetting their password signs them out everywhere.
- The audit log is append-only, holds no personal data, and branch admins only see rows for their own branches.
- Registration is by admin approval (default from `docs/QUESTIONS-FOR-SHUBH.md`); the request/approval flow arrives in phase 2. UI strings go through the English catalogue in `src/lib/i18n.ts`.

## Academic structure and students (phase 2)

- **Programmes and subjects** are a global catalogue: every admin reads it, only the super admin edits it.
- **Batches** belong to exactly one branch (timing, seats, dates, teachers who work in that branch, optional default fee plan). Seats are enforced under a row lock, so the last seat cannot be sold twice.
- **Students** belong to one branch and can hold several enrolments. A student can only be enrolled in a batch of their own branch (a student studying at two branches is two records for now).
- **Duplicate phone warning:** adding or editing a student with a phone number already used by a student *in the caller's branches* shows who it is and asks for confirmation. The check never looks outside the caller's scope, so it cannot leak another branch's students.

## Fees and receipts (phase 3)

Record-only: no payment gateway. Money is stored as integer paise.

- **Fee plans** (per branch): total, number of instalments, first due day, gap between instalments, optional GST percent (**0 = off by default**, added on top of the fee after discount). A student gets a *snapshot* of the plan when enrolled (with an optional discount and a required reason), so editing a plan later never rewrites existing fees. The fee can be changed only until the first payment is recorded.
- **Payments** (cash, UPI, bank, cheque) are recorded in one transaction that locks the enrolment, blocks any amount above the balance, takes the next receipt number and inserts the row. Two simultaneous payments can therefore never overpay, and **receipt numbers are unique and gap-free per branch** (`GN-00001`, `KP-00001`, ...) from a row-locked per-branch counter, with a unique index as a backstop. Money received is applied to instalments oldest-first, which drives the overdue status.
- **UPI QR**: each branch has a UPI ID and display name (Branches, super admin). The collect screen and the receipt show a `upi://pay?...` QR with the amount; the demo uses placeholder IDs like `demo.geetanagar@upi`. Staff confirm the money in their bank or UPI app and then record it.
- **Receipts** are a print-styled page (`/receipts/<id>`): use the browser's Print or Save as PDF. They show fee, discount, GST, paid to date, balance and a balance-due QR, and can be shared by WhatsApp link.
- **Dues** list sorts by overdue amount, with one-tap WhatsApp reminders (wa.me link, sent by a human click) and Collect.
- **Refunds** are recorded against a payment (never more than was paid), need a reason, and can drop the enrolment so remaining dues disappear.
- **Daily cash close** compares expected cash (cash payments minus cash refunds for the day) with the counted drawer, stores the difference, and then blocks any payment or refund dated on that closed day for that branch. Closing takes the same branch lock as payments, so a close cannot race a payment.
- Front desk speed: *Fees > Collect* is search, amount (pre-filled with the next instalment), one tap for the mode, one button. After saving it opens the receipt.

## Attendance and timetable (phase 4)

- **Marking** (`/attendance`, teachers and admins): pick a batch, everyone starts as **present**, one tap on a name cycles absent, late, present. The summary and the Save button stick to the bottom of the phone screen. Saving replaces any earlier sheet for that batch and date (one session per batch per day). Teachers can mark or correct the last 7 days only; admins any past date; future dates are refused. A teacher only sees batches they are assigned to (`batch_teachers`), which is stricter than the branch scope.
- **Roster** for a date = active enrolments that had joined by then.
- **Monthly %** = (present + late) / classes marked for that student that month. A student under **75%** is flagged on the monthly report and counted on the batch card. Students see their own monthly % on *My learning*.
- **Timetable** (`/timetable`): the page opens on one day's classes (see "Schedule changes" below) and keeps the weekly template underneath: recurring classes with room and teacher. Admins add and remove; teachers see their own batches. Adding a class is refused on a **batch**, **teacher** (across branches, without naming the other branch's batch) or **room** (same branch, case-insensitive) clash for the same weekday and overlapping times; touching times are fine. The clash check and the insert run under one advisory lock, so two admins cannot book the same slot.
- Audit rows for attendance and timetable hold ids and counts only.

## Scale: lists, search and indexes (phase A)

Built for 10,000+ students. Every list is **one page** (30 rows, never more than 50), read with a keyset cursor (`?after=...`) in a fixed order, with plain Next / First links that work without JavaScript. Students, a batch's roster, batches, payments, dues and the Dues report tab use the shared helper `src/server/paging.ts`; search (name or phone) uses `pg_trgm` indexes. Totals on those screens (outstanding, overdue, receipts, net takings) cover the whole filter, not the page. The collect-fee form carries a per-render token, so a form posted twice records one payment. Numbers and EXPLAIN output at 10,000 students are in `docs/SCALE-A.md`; the full write-up is `docs/PHASE-AB.md`.

Local-only scripts (they refuse any host but localhost): `scripts/seed-scale.ts` seeds 10k students on a local Postgres, `scripts/scale-timings.ts` prints timings and plans.

## Schedule changes (phase B)

`timetable_slots` stays the weekly template and is never edited for a one-off change. It is materialised into **occurrences** (a class on a date, generated for the next four weeks on demand and by the daily `/api/cron/occurrences`, idempotent) and every change is an **exception** on one occurrence:

- **Cancel** (reason required), **Move** (original is marked moved, linked to the new class), **Extra class**, **Substitute teacher** (admins), **Room change**, and **Undo** for each. Admins act on their branches; teachers on their own classes (not substitutes) and undo only their own changes.
- One clash check (`canPlace`, built on the same `placementClashes` rules as weekly slots): batch, teacher at any branch, room within the branch; touching times are fine. A weekly slot is also refused if it collides with a one-off class in the next four weeks. Everything runs under the timetable advisory lock.
- A cancelled (or moved-away) class has **no attendance sheet**; saving a sheet completes the class; a class cannot be changed after attendance, or once it is in the past. Only the newest change on a class can be undone, and only if the restored class still fits.
- Students and parents see today's classes with badges (Cancelled, Moved from/to, Extra class, Substitute, Room changed) and "Schedule changes this week" on `/home`, which stays a zero-JavaScript page.
- Every change writes an audit row (ids only; the staff-only note stays on the exception).

## Content library (phase 5)

- **Structure:** chapters per batch, items of type video, notes, DPP or link. Teachers add and manage items only for batches they teach (admins within their branches); a chapter of another batch cannot be used.
- **Visibility:** draft (hidden), published, or scheduled (published with a future time, India time). The single rule is `status = published and (publish_at is null or publish_at <= now)`; students never see drafts or scheduled items, not even by direct URL or API (404).
- **Video:** the teacher pastes a YouTube link or id (unlisted videos work); only the 11-character id is stored. The player embeds `youtube-nocookie.com` with `rel=0`, YouTube's own fullscreen off (so the **student-name watermark**, `Name · ••1234`, drifting over the player stays in view; the app's Fullscreen button fullscreens the whole player). Position is read from the embed's postMessage feed, saved every 10 seconds, and used as the start time next time (resume).
- **Notes and DPPs (PDF):** uploads are checked for the `%PDF-` signature and a 3 MB limit. Storage is behind one interface; each item remembers its adapter (`storage_kind`): `r2` (Cloudflare R2 over its S3 API, SigV4 implemented in `src/server/storage/sigv4.ts`) or `demo` (in-memory store with HMAC-signed links, used when no R2 is configured in demo mode). Opening a file goes through `/api/content/<id>/file`, which checks enrolment, publication and the download flag, logs the access and redirects to a link that **expires in 10 minutes**. Demo links are also bound to the signed-in user, so a link copied to another student fails with 403. Uploaded demo files live in server memory and are lost on restart; with a real database and no R2 the upload form is disabled.
- **Access log** (`content_access_log`): student views and downloads, ids and a hashed IP only. The content manager shows views and unique viewers per item.
- **Student view** (`/learn`): batches, chapters, items with Done / Resume badges.

## Tests (phase 6)

- **Question bank** (`/tests/bank`): per branch, filed under a subject (from the programme catalogue) and a free-text chapter, with difficulty. Types: multiple choice with one right answer, multiple choice with several right answers (all-or-nothing, no partial credit), and numeric (with an allowed tolerance). Plain text only. **CSV import** takes a template (`/tests/bank/template`), checks every row, and is all-or-nothing: if any row is bad nothing is imported and each problem is listed with its line number.
- **Test builder** (`/tests/new`): a teacher builds a test for a batch they teach (admins for their branches) by picking questions from that branch's bank. Settings: window (opens/closes, India time), time allowed, marks for a right answer, marks cut for a wrong answer (fractions such as 0.25 are fine). A test starts as a **draft**; students see it only after Publish. Questions are **copied** into the test, so editing or deleting a bank question never changes a past result.
- **Marks** are integers in hundredths in the database (no floating point). Right = +marks, wrong = -negative, not answered = 0. Ranks are competition ranks within the batch (equal marks share a rank: 1, 2, 2, 4).
- **Timed attempt** (`/learn/tests/<id>`): one attempt per student per test (a unique index; starting again returns the same attempt). The server stores the deadline (`min(start + duration, window end)`) and checks it on **every** autosave and on submit. The browser only counts down to the server's deadline. Answers autosave as they change, so closing the app loses nothing. A submit after the deadline is **rejected**; the attempt is closed from the answers saved before the deadline. An attempt that is never submitted is closed the same way the next time anyone looks (teacher results page, student page). Submitted attempts cannot be reopened, changed or restarted.
- **Results stay hidden** (no marks, no rank, no right answers) until the teacher publishes them, which is only possible **after the window closes**, so nobody can learn answers while others are still writing. After that the student sees marks, rank in batch, batch average, a topic-wise analysis (weakest topic first) and a question-by-question review with explanations. Staff see ranks, per-topic and per-question analysis at `/tests/<id>/results`.
- **Isolation:** every new table carries `branch_id` and the isolation tests cover them; a student's tests are limited to published tests of batches they are actively enrolled in (anything else is a 404), the student paper never contains answers or explanations, and no student function accepts a student id from the client.

## Student and parent app (phase 7)

- **Student** (phone first, bottom tab bar): Home (`/home`: today's classes from the timetable, new content, tests waiting, fee balance and next instalment, this month's attendance), My batches, Tests, Fees, Attendance. Notes open through the existing 10-minute signed links.
- **Home is a JavaScript-free page.** `/home` (student and parent) is the one Pages Router page in the app (`src/pages/home.tsx`, `unstable_runtimeJS: false`): server-rendered HTML and about 9 KB of CSS, no client JavaScript, no web font. It is read-only, so nothing needs hydrating, which is what keeps it fast on a slow phone (Lighthouse's main-thread time was dominated by React hydration and the web font; see *Performance* below). Its child-switch and sign-out controls are plain forms posting to `/api/session/*` (same-origin checked). Student and parent screens use the phone's own fonts (`src/lib/fonts.ts`); staff screens keep Plus Jakarta Sans. `/portal` still exists for teachers and sends students and parents to `/home`.
- **Parent**: a parent login is **linked to a student** (`parent_links`, one parent number can hold several children, with a child switcher). Admins link parents from the student page (**Parent login**). A parent sees only the linked child's attendance, fees (with how to pay) and published results. The parent screens never take a student id from the URL: the child comes from a cookie that is re-checked against the links on every request, so a tampered cookie falls back to the parent's own child. A parent has no access to staff or student routes.
- **Language:** the app is **English only**. Student and parent screens, the sign-in page and the admin menu still read their text from the catalogue in `src/lib/i18n.ts` (now a single `en` catalogue), so a language could be added back later, but there is no toggle, no language cookie and no per-account language setting (the unused `users.locale` column is left in place). Content items can still be tagged Hindi or English as a property of the lecture.
- **PWA:** `manifest.webmanifest` (standalone, 192/512 and maskable icons) and a service worker (`public/sw.js`). The worker caches **only** `/offline.html` and the app icons and answers failed page loads with the offline page. It never caches pages, API responses, files or signed links (every page is personal and every file link expires in 10 minutes); an e2e test lists the cache contents to prove it. Icons are generated by `scripts/make-icons.mjs`.

## Announcements, student notes and reports (phase 8)

- **Announcements** (`/announcements`): scope is **all branches** (owner only), **one branch** (owner, that branch's admin) or **one batch** (admins of the branch, or a teacher of that batch). A batch notice always stores its batch's branch. Students and parents see them on `/home` (server-rendered, still no JavaScript): notices for all branches, their own branch and the batches they are actively enrolled in, never another batch's. Teachers see only the notices of batches they work with and can remove only their own.
- **WhatsApp lists** (`/announcements/whatsapp`): pick a batch and a message (or start from a notice) and get one `wa.me` link per family (guardian number first, student number as fallback). A person presses each link; nothing is sent by the system and there is no API.
- **Student notes** (`/learn/notes` for students, `/notes` for staff): PDF, PNG or JPEG up to **3 MB** (SPEC said 10 MB; the host's request limit is 4.5 MB, so 3 MB, like staff PDFs). The kind of file is decided from its **magic bytes** (`%PDF-`, the PNG signature, `FF D8 FF`); a renamed `.exe` is refused whatever it is called, and a file name whose extension disagrees with its bytes is refused too. A note is **private** to its owner by default; the student can ask to share it, it waits for a teacher/admin of that batch (**pending**), who approves it (**shared** with the batch, credit shows the first name only) or turns it down (**rejected**, still only the owner's). Staff queries never include private notes. Files open through `/api/notes/<id>/file`, which returns a plain 404 unless the viewer may see that note, then redirects to the 10-minute signed link.
- **Reports** (`/reports`, admins): collections by day, branch and payment mode (payments minus refunds), dues, and monthly attendance per batch with the below-75% list. **CSV export** from each tab (`/reports/export`, spreadsheet-formula cells are defused, every export is audited with its row count only).

## AI layer (phase 9)

- **Switches** (`/ai`, owner and branch admins): fee-reminder drafts and the MCQ generator are on or off **per branch**; no row means off. The page shows which provider is connected and a log of recent requests.
- **Provider interface** (`src/server/ai/provider.ts`): the app only calls `AiProvider.complete()`. With `AI_BASE_URL`, `AI_API_KEY` and `AI_MODEL` all set it talks to any OpenAI-compatible `/chat/completions` server; with none set it uses a deterministic **demo provider** with realistic canned output, so the deployed demo works with no key. If only some are set it fails with a clear message. **No key is in the repository or on Vercel.**
- **Fee-reminder drafts** (`/fees/reminders`, English): one AI request writes the wording with `{student}`, `{amount}` and `{batch}` placeholders; this server fills them in from the dues data and builds a `wa.me` link per student. The model never sees a name or phone number. If its answer misses a placeholder the standard wording is used and the call is logged as unusable.
- **MCQ draft generator** (`/tests/ai`, teachers and admins): paste 200-8000 characters of a chapter's notes; student names (the branch roster), phone numbers and e-mail addresses are scrubbed before the notes leave the server. The answer is validated question by question (bad ones dropped, never repaired) and saved in `ai_question_drafts` as **drafts**. A draft reaches the question bank only when a teacher presses Approve (once; a rejected one is final).
- **`ai_calls` log**: branch, user, feature, provider, status (`ok`, `error`, `unusable`), size, latency and the pseudonymised prompt that was actually sent. Names, phones and e-mails are replaced by tokens (`src/server/ai/pseudonym.ts`). A person is limited to 40 AI requests an hour.
- **When AI is off or fails** the screen says so in plain words (`AI helpers are switched off for this branch...` / `The AI service did not answer... Nothing has been changed.`) and nothing is saved.
- **Not built:** the doubt assistant (pgvector/RAG); it was optional ("only if time remains").

## Hardening, backup and operations (phase 10)

- **Student logins:** *Students > a student > Student login* creates the student's sign-in (mobile number = the student's own number, a first password the admin chooses) or resets the password (also unlocks the account and signs the student out everywhere). It is branch-scoped like every student screen, refuses a number that another account already uses, and the Admissions page links approved requests straight to it. Changing a student's number moves the sign-in number with it.
- **Edit, not only recreate:** bank questions (pencil icon in the bank) and draft tests (*Edit draft*; only while nobody has started it and it is not published). Tests copy their questions, so editing a bank question never changes a test already built.
- **Cash close reopen:** the owner can reopen a closed day from *Fees > Cash close*, with a coded reason; the audit entry keeps the old figures. Payments can then be dated on that day again.
- **Forms keep what was typed** after a server error on sign-in, branch and staff forms (`src/components/keep-form.ts`, like phases 2-3).
- **Rate limits** (in memory per server instance; `src/lib/rate-limit.ts`): sign-in (failed tries only: 20 per address per 10 minutes, 10 per account per 15 minutes, plus the database lockout), the public admission form (6 per hour per address), every signed-in staff action (240 a minute per person), credential changes (30 an hour), uploads and CSV imports (20 per 10 minutes), student autosave and progress pings (600 a minute), file-open routes (120 a minute), backup (6 an hour), parent child-switch route. A limit answers with a plain message (forms) or HTTP 429 with `Retry-After` (routes).
- **Keep-alive:** `vercel.json` has one daily cron (`30 2 * * *`, Hobby allows once a day) calling `/api/cron/keepalive`, which reads the database so the free Supabase project is never idle for a week. With `CRON_SECRET` set the route answers only Vercel.
- **Backup** (*Backup*, owner only, `POST /api/backup`): one zip with every table as JSON and CSV, plus a manifest. Password hashes and login sessions are left out; R2 files are not included. Each download is audited. `npm run db:restore -- backup.zip` restores it into an empty migrated database (one transaction; refuses a database with data); afterwards `npm run admin:create` sets the owner's password and staff and students are reset from the app. Tested by export, restore and row-for-row comparison, and run against a real Postgres.
- **First owner:** `npm run admin:create` (`scripts/create-super-admin.ts`) creates the super admin of a real database, or resets that owner's password.
- **Accessibility:** axe-core (WCAG 2.0/2.1 A and AA) runs in Playwright on the main public, staff, student and parent screens and must report zero serious or critical violations.
- **Docs:** [`docs/RUNBOOK.md`](docs/RUNBOOK.md) (go-live, backups, what to do when something breaks), [`docs/TEST-PLAN.md`](docs/TEST-PLAN.md) and [`docs/KNOWN-RISKS.md`](docs/KNOWN-RISKS.md) for the later test, bug-hunt and comparison rounds.

## Performance (student home)

`node scripts/lighthouse-student-home.mjs https://gaurav-classes.vercel.app 3` signs in as the demo student, warms the instance, then runs Lighthouse (mobile preset, performance only) three times against `/home` and prints the median. Run it at BelowNormal priority (`$p = Get-Process -Id $PID; $p.PriorityClass = 'BelowNormal'`), as the laptop is also doing other work.

Measured on the deployed URL on 2026-12-02 at BelowNormal: **median 97** (runs 88, 97, 100; FCP 1.0-1.2 s, LCP 1.0-1.2 s, CLS 0; TBT 0-180 ms; the 88 run had a one-off Speed Index of 29 s). An earlier single run of the same build scored 100.

What it took (all measured locally at BelowNormal, whose CPU is slow enough that the 4x mobile throttle makes small costs large):

| Version of the student home | Lighthouse performance |
|---|---|
| App Router page, React hydration, Plus Jakarta Sans web font | 74-83, TBT 700-1450 ms (a bare `/login` page scored 75) |
| Same, Devanagari web font and backdrop blur removed | 79-83 |
| JavaScript-free Pages Router page, web font still loaded | 77-87, TBT 500-1100 ms |
| JavaScript-free page and system fonts (shipped) | 88-97 locally, 88-100 deployed |
| For reference: a tiny static `offline.html` | 88-94 |

So the two costs were hydration and the web font (blocking the font alone took the zero-JS page from 80s to 100). The remaining run-to-run spread (88-100) is this machine's noise: even the static offline page varies by that much.

## PWA evidence

`tests/e2e/phase67.spec.ts` ("installable..."): the manifest has name, `display: standalone`, `start_url`, a 192 and a 512 icon and a maskable icon (all fetched); the service worker becomes active and controls the page; Chromium's own `Page.getInstallabilityErrors` returns an empty list; after browsing private pages every cache is listed and holds only `/offline.html` and the two icons; with the network switched off a page load shows the offline page.

## Known limits (phases 4-5)

- One attendance sheet per batch per day (no multiple periods per day). One-off schedule changes exist since phase B; holidays/closures and bulk shifts (phase C) and per-class attendance (phase D) do not.
- YouTube unlisted links can still be shared; the watermark is a deterrent, not DRM. Fullscreen is the app's own button.
- Demo uploads are per server instance and ephemeral; the seeded demo notes are re-created on every cold start.

## Tests

- `npm test`: Vitest on in-memory PGlite (access control, branch isolation for every table including the phase 4-7 tables, scoring against hand-computed fixtures, attempt window and reopening rules, parent isolation, CSV import, flows, money logic, attendance %, clash rules, content visibility, signed-link expiry, SigV4 vector).
- `tests/unit/pg-concurrency.test.ts` runs the receipt-number, over-payment, refund, seat and cash-close races against a **real Postgres** with many parallel connections. It runs when `TEST_PG_URL` is set (CI sets it); locally: `docker run -d -e POSTGRES_PASSWORD=postgres -p 55432:5432 postgres:16-alpine` then `TEST_PG_URL=postgres://postgres:postgres@localhost:55432/postgres npm test`.
- `npm run test:e2e`: Playwright (1 worker) against the production build: 61 tests locally (the screenshot specs are skipped without `SHOTS=1`), including the 360 px no-horizontal-scroll checks for every student and parent screen in English, a full timed test with the real clock (build, publish, attempt, server closes it, publish results), parent isolation, the JavaScript-free home with JavaScript switched off, and the PWA checks. Totals at the last run: 184 unit tests (176 on PGlite and 8 against a real Postgres), 61 e2e tests (the screenshot specs only run with `SHOTS=1`).

## Known limits (phases 6-7)

- Marks, rank and answers are **not instant**: they appear when the teacher publishes results, which is only allowed after the window closes. This is deliberate (acceptance rule: no answers before results are published); SPEC's "instant result" is replaced by it.
- Each student gets one official attempt. Released results offer unlimited timed practice and separate wrong/skipped sets. Practice stays out of ranks and reports. Review intervals are 1, 3 and 7 days, then weekly until two consecutive correct answers. The paper keeps its subject order. There is no shuffle or subjective (photo) marking.
- Test content is plain text (no images or maths markup yet).
- A student's login is created by staff from the student page (phase 10); parent logins likewise.
- Parent screens do not show announcements (phase 8) and show the UPI ID as text rather than a QR.
- The deployed demo keeps data per serverless instance, so starting a test there can land on an instance that does not know the attempt; run the attempt flow locally or in CI (all such e2e tests skip on `*.vercel.app`).
- A loaded test or class can recover from a dropped connection. Pending answers, votes, chat and board marks use tab-scoped session storage until acknowledged. Keep the tab open and reconnect before the server deadline or poll closure. Private pages and notes are not cached for offline navigation.

## Known limits

- Hobby plan on Vercel is non-commercial. Decide hosting before real fee collection (see SPEC section 2).
- Optional 2FA from the build plan is not built yet.
- Against a deployed demo-mode URL (per-instance memory) write-then-read e2e tests skip on `*.vercel.app`. Against a **real database** set `E2E_LIVE_DB=1`: `tests/e2e/bughunt1-live.spec.ts` then runs a full lifecycle with `BH-` names (see `docs/BUGHUNT-1.md`). The older stateful specs change seeded demo rows, so they are meant for local and CI runs, not for the live database.
- English only: Hindi was removed from the UI on 2026-12-02 (the earlier Hindi catalogue and the language toggle are gone).
