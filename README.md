# Gaurav Classes

Multi-branch coaching-centre management system (Kanpur). Product spec and plan live in `docs/` (`SPEC.md`, `BUILD-PLAN.md`, `QUESTIONS-FOR-SHUBH.md`).

**Status:** phases 0-3 done: scaffold, CI, deploy, auth, roles, branches, staff, audit log, admin shell (phases 0-1); programmes, subjects, batches, students, public admission requests, enrolments (phase 2); fee plans, instalments, payments, UPI QR, printable receipts, dues, refunds, daily cash close (phase 3).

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

## Tests

- `npm test`: Vitest on in-memory PGlite (access control, branch isolation for every table, flows, money logic).
- `tests/unit/pg-concurrency.test.ts` runs the receipt-number, over-payment, refund, seat and cash-close races against a **real Postgres** with many parallel connections. It runs when `TEST_PG_URL` is set (CI sets it); locally: `docker run -d -e POSTGRES_PASSWORD=postgres -p 55432:5432 postgres:16-alpine` then `TEST_PG_URL=postgres://postgres:postgres@localhost:55432/postgres npm test`.
- `npm run test:e2e`: Playwright (1 worker) against the production build.

## Known limits

- Hobby plan on Vercel is non-commercial. Decide hosting before real fee collection (see SPEC section 2).
- Optional 2FA from the build plan is not built yet.
- Demo mode is per serverless instance, so write-then-read e2e tests skip on `*.vercel.app` and run in CI and locally.
- Forms from phase 1 (login, branch, staff) still use plain form actions, so fields reset after a server-side error; the phase 2-3 forms keep what was typed (`src/components/keep-form.ts`).
- Cash close cannot be reopened yet; a wrong close needs a database edit by the owner.
- Hindi strings: shell and public form labels go through `src/lib/i18n.ts`; the new admin screens are English-only until phase 7.
