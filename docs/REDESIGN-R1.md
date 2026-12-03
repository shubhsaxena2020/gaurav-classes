# Redesign round R1 (feel, theme, shell)

Why: the owner called the dashboard "laggy and slow, features get stuck, static". Measured server time is fine (page changes 0.15 to 0.25 s, actions about 0.9 s, cold sign-in about 3.5 s). The real gap was feedback: nothing said "working", "done" or "failed". R1 is about feedback and look, not server speed.

## Theme
Board green with a marigold accent (a classroom board and chalk-yard feel, distinct from the usual blue SaaS look). Light and dark, toggle remembered in the `gc_theme` cookie (no flash: the server writes `data-theme` on `<html>`); without a cookie it follows the OS. Fonts: Figtree for text, Bricolage Grotesque for headings. Tokens, contrast numbers and the type scale are in `docs/DESIGN-SYSTEM.md`. Old token names (`brand`, `ink`, `surface`) were kept with new values so every page re-themed at once.

## What shipped
- Component kit in `src/components/ui`: Button, SubmitButton, IconButton, Card/Panel, StatTile (count-up), Badge, Tabs, Dialog/Drawer, ConfirmDialog, Toast, Skeleton, EmptyState, Table (card layout on phones), Field and inputs, Avatar, ProgressRing, Sparkline.
- App shell: collapsible sidebar (`gc_nav` cookie), top bar, Ctrl+K palette (pages, students, batches via `paletteSearchAction`, scoped and permission-checked), bell with a real inbox feed, profile menu (theme, change password, sign out), phone bottom tab bar with a "More" sheet. No floating banners; zoom is never blocked.
- New `/account` page: change password (checks the current one, signs other devices out, keeps this one signed in, audit entry).
- Login redesign with a pending "Signing in" button.
- Motion is CSS-first (page enter, stagger, lift, press, skeleton shimmer, top progress bar, view transitions) and switched off under `prefers-reduced-motion`.

## Action feedback pattern
Every server action returns `ActionState { ok, message, error }`.
- Success: a toast (`FormMessage` / `useResultToast`). Errors stay inline next to the form.
- Pending: `Button` goes `aria-busy` and disabled. Forms from `useFormStatus` do it by themselves; forms driven by `useActionState` (via `keepForm`) pass `loading={pending}`.
- Plain server-action forms use `ActionForm` (pending, double-submit guard, toast, optional `confirm`, works before hydration by posting to the real action).
- Deletes ask first (ConfirmDialog): tests, announcements, items, chapters, questions, parent links, timetable slots.
- `useOptimistic` only for safe toggles (syllabus unit covered). Never for money.
- Dashboard recent activity streams in under Suspense with a skeleton. There is no route-level `loading.tsx` on purpose (it would change status codes).

## Speed
Shell layout: 5 sequential queries became one parallel round. `loadAuthedUser` and `listProgrammes` also run their queries in parallel. Numbers locally use PGlite, so they show round-trip structure rather than network cost; production Postgres benefits more per round trip removed.

## Tests
New `tests/e2e/r1.spec.ts`: pending state on a slow action with no double submit, toast after an action, optimistic syllabus row, reduced motion, palette opens and navigates, theme persists, rail persists, bell, phone tab bar, wide screen. Existing specs were updated where an inline success text became a toast. Axe checks stay green.

## Screenshots
`docs/screenshots/r1/` (produce with `SHOTS=1 npx playwright test r1-shots --project=desktop`): shell plus key pages for owner, teacher and student, 1440 and 390, light and dark.

## Open items for R2
- Remaining pages still use older table markup in places; move them to `Table`.
- `/home` (Pages Router) keeps its JS-free design and only picks up the new tokens and fonts.
- Real-Postgres timings after deploy; nothing here was deployed.

## `/home` decision
Stays on the Pages Router with no client JS (`unstable_runtimeJS: false`), so SSR content with JS off and the lowest JS cost; it only picks up the new tokens and fonts. Lighthouse mobile (local production build, 2 runs): 96 and 99, LCP 0.7 to 0.8 s, CLS 0.

## Final checks
tsc clean, vitest 488 passed, Playwright 110 passed (30 skipped by project), lint: 2 pre-existing errors (`inbox/page.tsx` link, `phaseh.spec.ts` prefer-const) left alone.
Open: on a 390 px phone the branch switcher label truncates ("All branc").
