# R4a: the owner's six complaints (4 Dec 2026)

Branch `r4a` (based on origin/main 583e62d, phase K merged in). One additive migration: `drizzle/0018_r4a_student_list_indexes.sql`. One new dependency: `recharts`.

## 1. "Clicked Fees, 5 s later still not switched"

Causes found: (a) every `next/link` prefetched its route on load, so one page view fired ~30-40 server renders and real clicks queued behind them; (b) nothing was shown while a slow route rendered; (c) a bug in `nav-progress`: its click listener ran in the bubble phase on `document`, after `next/link` had already called `preventDefault()`, and it ignores defaulted events, so **the top progress bar never appeared for any in-app link**.

Fixes:
- `src/components/ui/link.tsx`: a thin wrapper over `next/link` with `prefetch={false}` by default; every import of `next/link` in `src/` now uses it (66 files, mechanical). Choice: no prefetch anywhere, plus **hover/focus-intent prefetch only in the sidebar** (120 ms rest of the pointer, or keyboard focus, one route at a time, never on touch). Reason: the owner's complaint is the queue; intent prefetch gives the instant feel for the link about to be clicked without any storm.
- Client-side pending skeleton (`ui/nav-pending.tsx`): a click on a sidebar link shows a `PageSkeleton` (stat tiles / chart blocks / rows shaped like the target page) at once, until the new route renders. Route `loading.tsx` files were tried and removed: they make Next stream the response with HTTP 200 before `notFound()` / `redirect()` can run (wrong status codes) and break the JS-free pages.
- `nav-progress` now listens in the capture phase; the bar shows on the click itself. Its glow was removed (theme).

Measured on a production build (`next build && next start`), Chromium, 1366x768, CDP CPU 4x + Fast 3G (1.6 Mbit/s, 562 ms RTT) applied from page load, demo database, script in the round's scratch dir (`measure-nav`): one `/dashboard` load, then click each of 5 sidebar links 1.2 s after load.

| | before (583e62d) | after (r4a) |
|---|---|---|
| server document + RSC requests for ONE page load | **29** | **1** (the document) |
| click to visible feedback (progress bar or skeleton) | never (0 of 5 clicks showed any) | 8-60 ms on 8 of 10 clicks in two runs; two outliers (1.3 s, 3.3 s) when the throttled main thread was still hydrating the charts |
| click to skeleton | no skeleton exists | 1.1-4.2 s only where the server was slow enough to show it (fast routes go straight to content) |
| click to content (Fees / Students / Reports / Attendance / Admissions) | 1.9 / 1.8 / 1.2 / 1.0 / 1.7 s | run 1: 4.8 / 1.3 / 5.0 / 1.4 / 1.9 s; run 2: 2.0 / 4.3 / 2.3 / 1.1 / 1.8 s |

Honest reading: locally there is no queue to fight (one user, an in-memory database, no cold lambdas), and the "before" clicks were instant only because prefetch had already run on an idle server. The production complaint (5 s) came from ~40 λ renders queued per page view; that is gone (29 -> 1). Click-to-content is not faster locally; what changed is that nothing is queued and every click gives visible feedback in tens of milliseconds. Verify on production after deploy (Vercel function invocations per page view).
Test: `tests/e2e/r4a.spec.ts` (request count per load <= 3; progress bar within 500 ms of a click while the route is held for 1.5 s) and a unit test that the wrapper defaults to `prefetch=false`.

## 2. "Added student 'shubh', not in admissions or the student list"

The student was saved. The list was sorted by name with a case-sensitive collation (lowercase after every capital, so on a later page) and `/admissions` only lists public-form requests.
- `/students` default is **newest first** (`created_at desc, id desc`); a toggle gives **A-Z ignoring case** (`lower(name), id`). Keyset cursors for both: the newest-first cursor carries `created_at::text` (microsecond precision; a JS Date would drop digits and could skip rows). Callers that want a name order (command palette search, the batch "enrol a student" picker) pass `sort: "az"`.
- Migration `0018` (additive, `IF NOT EXISTS`): `students_created_idx (created_at desc, id desc)` and `students_lname_idx (lower(name), id)`, both partial on `deleted_at is null`. EXPLAIN ANALYZE on 10,000 students in PGlite: newest-first 31 rows 5.4 ms (seq scan + top-N sort) -> 0.11 ms with the index; A-Z 9.1 ms -> 0.22 ms (index scan, no sort). The gap grows with table size, so the index is justified. Apply the migration before the code (old code ignores the indexes).
- After "Add student" (dashboard quick action, `/students`, the form itself: all one form) the redirect is `/students/<id>?added=1`; the profile shows a toast "<name> was added" (`FlashToast`, removes the flag from the URL).
- `/students` shows a **New** badge on students created in the last 24 h.
- `/admissions` has the line "Students added directly by staff are not requests ... they are in Students" with a link, and a **Recently added by staff** strip (last 10 students not created from an admission request, in the viewer's scope).
Tests: `tests/unit/r4a.test.ts` (order new/az, lowercase, paging walks every row once in both orders, staff-added strip scoped by branch), `r4a.spec.ts` (full flow from the dashboard).

## 3. "The theme is flashy. Use red and white."

Light red and white by default; see the top of `docs/DESIGN-SYSTEM.md` for the token table. One brand red `#c62828` (white on it 5.6:1) for primary buttons, active menu item, links, focus, key numbers; white and near-white surfaces; neutral greys; danger/overdue is a darker maroon `#7a1414` and always has a warning icon (Badge, FormMessage). Sidebar and login panel are light, the marigold, gradients, glows, blur blobs and the grid texture are gone, the skeleton is an opacity pulse. Dark mode stays a profile-menu toggle, re-tuned (red `#ef6b6b` on neutral charcoal); the OS dark setting is no longer followed (light is the default for everyone). AA contrast: axe (serious/critical = 0) on dashboard, reports, students, fees, admissions in light and dashboard, reports, students in dark (`r4a.spec.ts`), plus the existing axe suite. The PWA manifest colours follow; the PNG app icons were not redrawn (see "left").

## 4. "Use real analytics"

Recharts (new dependency, `recharts@^3.11`) through the shadcn/ui chart pattern: `src/components/ui/chart.tsx` (ChartContainer with a config of label/colour per series -> CSS variables, tooltip and legend content, adapted to our tokens `--chart-1..5`). Charts are client components in `analytics-charts.tsx`, loaded with `next/dynamic({ ssr: false })` in `analytics-lazy.tsx`; the page shows a skeleton until the chunk arrives. The Recharts chunk is ~487 KB raw / ~137 KB gzip and only loads on `/dashboard` (owner, branch admin) and `/reports`; no other page's JS changed.

Data: `src/server/analytics.ts`, every function takes the caller's `Scope` and filters in SQL (teachers get empty results), reads the summary tables where one exists, and returns at most a few hundred numbers:
| Chart | Source | Granularity |
|---|---|---|
| Collections trend | `collections_daily`, net of refunds | daily for 7/30/90 days, monthly for 12 months |
| Attendance % trend | `attendance_sheets` + absences (75% reference line) | daily, monthly for 365 |
| Dues ageing | payments/refunds/`fee_instalments`: not yet due, 1-30, 31-60, 61-90, over 90 days past the oldest unpaid overdue instalment | buckets (sum equals the dues total and overdue total on the dues screen, unit-tested) |
| Admissions | new students and new enrolments per month | 12 months |
| Batch fill rate | capacity vs active enrolments, fullest first | top 10 |
| Test score distribution | submitted attempts of tests closed in range, 10 bands of % of total marks | range |
Range picker (7 / 30 / 90 / 365 days) is plain links (`?range=`); the branch filter is the existing branch switcher in the top bar (the scope is already narrowed to it). Tooltips, legends, empty states ("No collections in this period yet"). Placed on the owner and branch-admin dashboards (two headline charts first, four more below) and at the top of `/reports`. The old hand-made SVG trend on the owner dashboard was removed (`OwnerTrends`); the branch dashboard's small 14-day collections strip is unchanged.

## 5. "The dashboard is too big on a laptop"

From 1024 px the root font is 14.5 px (every rem size and space shrinks ~9%), sidebar 14 rem (was 17), collapsed rail 4 rem, top bar 3 rem (was 4), page padding and gaps smaller, stat tiles tighter, content width up to 88 rem, owner KPI tiles in one row (four after the de-slop pass below). `r4a.spec.ts` asserts that at 1366x768 and 1440x900 the "Active students" and "Overdue fees" tiles and the main collections chart end above the fold. Phones (390 px) keep the full size; there is a no-horizontal-scroll check on the student home.

## 6. "Enable document uploads and the other features"

New `src/server/storage/supabase.ts`: Supabase Storage as a file store. `uploadStore()` order: R2 (if `R2_*`), else Supabase (if `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`), else the in-memory demo store (demo mode only), else a clear error. Private bucket, name from `SUPABASE_STORAGE_BUCKET` (default `gaurav-docs`), created on first upload if missing (idempotent: "already exists" counts as success; a deleted bucket is re-created once). Upload is server-side with the service key; downloads use a signed URL minted per request (10 minutes, same TTL as R2) after the app's own authorisation (the same `documentLink` / `noteLink` / `itemLink` callers as before; students' files are never reachable without that check). `storage_kind` is `supabase`, so a file can later move to R2 item by item. All existing size, type and magic-byte checks are untouched (they live in the callers). `FileStore.signedGetUrl` may now return a Promise (3 call sites await it).
Why plain `fetch` and not `@supabase/storage-js`: three REST calls (create bucket, upload, sign); the SDK adds a dependency and polyfills to a serverless function for nothing. Unit-tested with a mocked fetch (config, private bucket creation once, idempotence, upload URL/headers, failure messages, signing + 600 s expiry + attachment name, store selection order). The real Supabase was not called.
The content "Add item" PDF picker is now enabled whenever any store exists (`uploadsAvailable()`).

### Features gated by env or config

| Feature | Needs | Enabled by this round? |
|---|---|---|
| Student document locker (`/documents`), student notes upload, content-library PDF upload | a file store: `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` (already in production) or `R2_ACCOUNT_ID/R2_ACCESS_KEY_ID/R2_SECRET_ACCESS_KEY/R2_BUCKET` | **Yes** (Supabase backend; optional `SUPABASE_STORAGE_BUCKET`) |
| Win photos | a file store + a photo column + an image-serving route (CSP `img-src 'self'` blocks a cross-origin signed URL) | No: not built (was never built, R3 open item). Needs a proxy route that streams the image from the store or an `img-src` entry for the Supabase host |
| Web push alerts (`/inbox/alerts`, system page "On/Off") | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (`mailto:you@example.com`) from `npx web-push generate-vapid-keys`; also `CRON_SECRET` so the job drain that sends them may run on Vercel | No: set in Vercel by the coordinator. No keys are in the repo |
| Scheduled jobs (keepalive, timetable occurrences, push/job drain) | `CRON_SECRET` on the Vercel project (cron sends it as a bearer token); drain refuses to run on Vercel without it | Config only |
| AI helpers (drafting, MCQ) | `AI_BASE_URL` + `AI_API_KEY` + `AI_MODEL` (any OpenAI-compatible server); otherwise a built-in demo writer | No: needs a provider and key; switched per branch under AI settings |
| Login/session | `AUTH_SECRET` | Already set |
| Database | `DATABASE_URL` / `POSTGRES_URL` (+ `POSTGRES_URL_NON_POOLING` or `MIGRATE_DATABASE_URL` for migrations, `DB_POOL_MAX` optional) | Already set |
| Email / SMS | not implemented (WhatsApp is click-to-chat links, no API) | n/a |
| Demo data banner and in-memory database | no `DATABASE_URL` | n/a |

## 7. De-slop pass (spec: `Projects/DESLOP-DASHBOARD.md`), folded into the same redesign

Applied to every role: owner, branch admin (`/dashboard`), teacher (`/portal`), student and parent (`/home`).
- **Removed**: the "Good day, <name>" / "Welcome, <name>" / "Hello, <name>" banners and their "Overview of... / Here is what is happening" subtitles (the page title is the top bar; the page `h1` is screen-reader only on the staff dashboards). No glows, gradients, coloured shadows or hover lift (a card hover only tints its border). Badge soup: "Marked" is plain muted text, a status colour only appears where it signals a problem (overdue, unmarked, low attendance).
- **One type scale** (`globals.css`: `.t-label` 11px uppercase 0.06em, `.t-section` 15px, `.t-kpi` 26px tabular, `.t-page` 20px; body 13-14px) and **one card style** (1px border, 12px radius, hairline shadow, 16px padding, no card-in-card: the collapsible sections are plain rows, not boxed).
- **Hierarchy, top to bottom**: action bar (quiet outlined buttons left, ONE primary CTA right; "Collect fees" for owner and branch admin with the overdue amount shown on hover/focus, "Mark attendance" with the unmarked-class count for a teacher, "Study material" / "Fees" with the balance for student / parent), 4 KPI cards (label top-left, small muted icon top-right, number, one context line: green good, red bad, muted otherwise), one real chart (collections with axes, gridlines, the last point marked, 7/30/90/365 picker), a "Needs attention" list (checkbox-style rows, right-aligned muted metadata), one compact quick-links strip (role-aware), then collapsed rows: "More charts" (attendance, dues ageing, admissions, batch fill, scores), "Branches compared" (owner), and for the branch admin Today's classes / Overdue fees / Queue and closures / Recent collections. The teacher has no chart (her scope has no analytics); her main block is today's classes.
- **Sidebar**: section labels Overview / Academics / Money / People, small monochrome icons, active item a subtle tint (no accent bar), rarely used pages under "More (n)" (opens by itself when you are on one of them, and is open in the phone sheet), Settings and Help pinned at the bottom (Help opens the palette; there is no separate help page).
- **Ctrl/Cmd+K palette** rebuilt on `cmdk` (new dependency, the library behind shadcn's Command): role-aware Quick actions (the first one is highlighted so Enter runs it; N = new student, P = post a notice, T = new test, A = review admissions, only while the search box is empty), every page the role may open, students/batches by name or phone, theme switch. The wide header search bar is now a small "Ctrl K" button.
- Skipped on purpose: frosted glass.
Tests: `tests/e2e/r4a-deslop.spec.ts` (no banner/gradient/blurred shadow for all five logins, one primary CTA, at most 4 KPI tiles, hover shows the overdue amount, grouped sidebar and More, palette Enter/N and role gating). Before/after screenshots at 1440x900 and 390x844 for every role: `docs/screenshots/r4a/before/` and `docs/screenshots/r4a/after/` (`SHOTS=1 SHOTS_PHASE=before|after npx playwright test r4a-deslop-shots`).

## Tests

Heavy runs were done on laptop 2 (committed HEAD), screenshots locally.
- typecheck clean; `eslint` exits 0 (12 pre-existing warnings, no errors).
- Unit (Vitest): 533 passed, 18 skipped (24 files; `tests/unit/r4a.test.ts` has 17 of them).
- E2E desktop: full suite 123 passed / 8 failed before the last fixes (axe name-in-label on the palette button, sidebar "More" in two specs, a `Search` button name clash); after the fixes the affected specs (phase10, phasea, phasef, phaseg, r1, r2, r4a) 131 passed, 0 failed, and r1, r2, r4a-deslop, phaseh, phasef, phaseg again on the final commit 34 passed, 0 failed.
- E2E mobile: 20 passed, 1 skipped.
- New: `tests/e2e/r4a.spec.ts`, `r4a-deslop.spec.ts`. Specs changed because behaviour legitimately changed: r2, r3, flows, phase67, phasef, phaseg, screenshots (collapsed sections, no greeting, sidebar More). Screenshots: `r4a-shots.spec.ts`, `r4a-deslop-shots.spec.ts` (`SHOTS=1`), demo data only, in `docs/screenshots/r4a/`.
- Local runs: `PW_GPU=1` (or `E2E_GPU=1`) adds GPU launch args; `PW_PORT` picks the port.

## Left / not done

- Win photos (see the table). App icon PNGs are still the old green and marigold artwork.
- Local numbers cannot reproduce the production queue; re-measure Vercel invocations per page view after deploy.
- The reports tabs (`?r=`) drop the chosen chart range when switching tab.
