# Gaurav Classes

Multi-branch coaching-centre management system (Kanpur). Product spec and plan live in `docs/` (`SPEC.md`, `BUILD-PLAN.md`, `QUESTIONS-FOR-SHUBH.md`).

**Status:** phases 0-5 done: scaffold, CI, deploy, auth, roles, branches, staff, audit log, admin shell (phases 0-1); programmes, subjects, batches, students, public admission requests, enrolments (phase 2); fee plans, instalments, payments, UPI QR, printable receipts, dues, refunds, daily cash close (phase 3); attendance, monthly attendance %, low-attendance flag, weekly timetable with clash detection (phase 4); content library with YouTube and signed-URL file storage, publish/schedule, progress and resume, access log, watermarked player (phase 5).

## Live demo

- URL: https://gaurav-classes.vercel.app (Vercel Hobby, region bom1, deployed from this repo)
- Health check: `/api/health`
- Demo mode: no database is configured yet, so the app runs on an in-memory PGlite Postgres seeded with **fictional** data. It resets on every restart or cold start.

### Demo logins (shared password `Demo@1234`)

| Role | Mobile | Email |
|---|---|---|
| Super admin | 9000000001 | owner@demo.gauravclasses.test |
| Branch admin, Geeta Nagar | 9000000002 | admin.geeta@demo.gauravclasses.test |
| Branch admin, Kalyanpur | 9000000003 | admin.kalyanpur@demo.gauravclasses.test |
| Teacher, Geeta Nagar | 9000000011 | teacher.math@demo.gauravclasses.test |
| Student | 9000000021 | student@demo.gauravclasses.test |
| Parent | 9000000031 | parent@demo.gauravclasses.test |

Sign in with the mobile number or the email. The login page in demo mode has one-tap buttons that fill the form.

## Public admission form

`/register` needs no sign-in. A parent picks a branch (and optionally a batch) and sends a request; it is rate limited per IP and has a honeypot field. Nothing becomes a student until a branch admin approves it from **Admissions**, which creates the student and enrols them in the requested batch in one transaction. If the phone number already belongs to a student the admin can see, the inbox warns and offers to link the request to that student instead of creating a duplicate.

## Stack

Next.js 16 (App Router) + React 19, Tailwind 4, Drizzle ORM on Postgres, jose JWT sessions + bcryptjs, zod, Vitest + Playwright. Same conventions as `myra-clinic-ms`.

## Scripts

```
npm run dev          # local dev server (demo mode if no DATABASE_URL)
npm run build        # embeds migrations, then next build
npm run lint | typecheck | test | test:e2e
npm run db:generate  # drizzle-kit generate + embed migrations
npm run db:migrate   # apply drizzle/ to DATABASE_URL (or MIGRATE_DATABASE_URL)
```

E2E uses 1 worker and starts the production build on port 3217. Against a deployed URL: `E2E_BASE_URL=https://... npx playwright test`. Screenshots: `SHOTS=1 npx playwright test screenshots` (writes `docs/screenshots/`).

## Environment

| Variable | Purpose |
|---|---|
| `AUTH_SECRET` | Required in production, 32+ chars. Signs session cookies. |
| `DATABASE_URL` / `POSTGRES_URL` | Pooled Postgres URL (Supabase pooler). Unset = demo mode. |
| `MIGRATE_DATABASE_URL` / `POSTGRES_URL_NON_POOLING` | Direct URL used by `db:migrate`. |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | Cloudflare R2 (S3 API) for notes/DPP PDFs. All four set = new uploads go to R2 and students get 10-minute presigned links. Unset = the in-memory demo file store (demo mode only). No R2 account exists yet, so the R2 path is covered by a signing test against AWS's published example, not by a live bucket. |

## Moving off demo mode

1. In Vercel, open the project, Storage, create a Supabase (Postgres) database. Vercel injects `POSTGRES_URL` and `POSTGRES_URL_NON_POOLING`.
2. Run `npm run db:migrate` once against the non-pooling URL.
3. Create the first super admin in the database (a seed script for production arrives with phase 10); demo seed data is never loaded into a real database.

## Access model (phase 1)

- Roles: super admin, branch admin, teacher, student, parent. Permission matrix and route rules are in `src/lib/permissions.ts`.
- Every data-access function takes a `Scope` (`src/server/scope.ts`). Super admin sees all branches; everyone else only their own. Branch admins can manage teachers in their own branches only; only the super admin manages branches.
- Login accepts mobile or email; 5 wrong passwords lock the account for 15 minutes; IP and identifier rate limits sit on top. Deactivating a person or resetting their password signs them out everywhere.
- The audit log is append-only, holds no personal data, and branch admins only see rows for their own branches.
- Registration is by admin approval (default from `docs/QUESTIONS-FOR-SHUBH.md`); the request/approval flow arrives in phase 2. UI strings go through `src/lib/i18n.ts` so Hindi (phase 7) is a catalogue change.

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
- **Timetable** (`/timetable`): weekly recurring classes with room and teacher. Admins add and remove; teachers see their own batches. Adding a class is refused on a **batch**, **teacher** (across branches, without naming the other branch's batch) or **room** (same branch, case-insensitive) clash for the same weekday and overlapping times; touching times are fine. The clash check and the insert run under one advisory lock, so two admins cannot book the same slot.
- Audit rows for attendance and timetable hold ids and counts only.

## Content library (phase 5)

- **Structure:** chapters per batch, items of type video, notes, DPP or link. Teachers add and manage items only for batches they teach (admins within their branches); a chapter of another batch cannot be used.
- **Visibility:** draft (hidden), published, or scheduled (published with a future time, India time). The single rule is `status = published and (publish_at is null or publish_at <= now)`; students never see drafts or scheduled items, not even by direct URL or API (404).
- **Video:** the teacher pastes a YouTube link or id (unlisted videos work); only the 11-character id is stored. The player embeds `youtube-nocookie.com` with `rel=0`, YouTube's own fullscreen off (so the **student-name watermark**, `Name · ••1234`, drifting over the player stays in view; the app's Fullscreen button fullscreens the whole player). Position is read from the embed's postMessage feed, saved every 10 seconds, and used as the start time next time (resume).
- **Notes and DPPs (PDF):** uploads are checked for the `%PDF-` signature and a 3 MB limit. Storage is behind one interface; each item remembers its adapter (`storage_kind`): `r2` (Cloudflare R2 over its S3 API, SigV4 implemented in `src/server/storage/sigv4.ts`) or `demo` (in-memory store with HMAC-signed links, used when no R2 is configured in demo mode). Opening a file goes through `/api/content/<id>/file`, which checks enrolment, publication and the download flag, logs the access and redirects to a link that **expires in 10 minutes**. Demo links are also bound to the signed-in user, so a link copied to another student fails with 403. Uploaded demo files live in server memory and are lost on restart; with a real database and no R2 the upload form is disabled.
- **Access log** (`content_access_log`): student views and downloads, ids and a hashed IP only. The content manager shows views and unique viewers per item.
- **Student view** (`/learn`): batches, chapters, items with Done / Resume badges.

## Known limits (phases 4-5)

- One attendance sheet per batch per day (no multiple periods per day); no timetable exceptions (holidays, cancelled classes) yet.
- YouTube unlisted links can still be shared; the watermark is a deterrent, not DRM. Fullscreen is the app's own button.
- Demo uploads are per server instance and ephemeral; the seeded demo notes are re-created on every cold start.
- Parents have no attendance or content view yet (phase 7).

## Tests

- `npm test`: Vitest on in-memory PGlite (access control, branch isolation for every table including the phase 4-5 tables, flows, money logic, attendance %, clash rules, content visibility, signed-link expiry, SigV4 vector).
- `tests/unit/pg-concurrency.test.ts` runs the receipt-number, over-payment, refund, seat and cash-close races against a **real Postgres** with many parallel connections. It runs when `TEST_PG_URL` is set (CI sets it); locally: `docker run -d -e POSTGRES_PASSWORD=postgres -p 55432:5432 postgres:16-alpine` then `TEST_PG_URL=postgres://postgres:postgres@localhost:55432/postgres npm test`.
- `npm run test:e2e`: Playwright (1 worker) against the production build.

## Known limits

- Hobby plan on Vercel is non-commercial. Decide hosting before real fee collection (see SPEC section 2).
- Optional 2FA from the build plan is not built yet.
- Demo mode is per serverless instance, so write-then-read e2e tests skip on `*.vercel.app` and run in CI and locally.
- Forms from phase 1 (login, branch, staff) still use plain form actions, so fields reset after a server-side error; the phase 2-3 forms keep what was typed (`src/components/keep-form.ts`).
- Cash close cannot be reopened yet; a wrong close needs a database edit by the owner.
- Hindi strings: shell and public form labels go through `src/lib/i18n.ts`; the new admin screens are English-only until phase 7.
