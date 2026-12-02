# Gaurav Classes

Multi-branch coaching-centre management system (Kanpur). Product spec and plan live in `docs/` (`SPEC.md`, `BUILD-PLAN.md`, `QUESTIONS-FOR-SHUBH.md`).

**Status:** phases 0 and 1 done: scaffold, CI, deploy, auth, roles, branches, staff, audit log, admin shell.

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

## Known limits

- Hobby plan on Vercel is non-commercial. Decide hosting before real fee collection (see SPEC section 2).
- Optional 2FA from the build plan is not built yet.
