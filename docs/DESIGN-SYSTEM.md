# Design system (R1, 3 Dec 2026)

Owner feedback: "very static and AI-slop. Choose an appropriate theme, animations, buttons and motion; make it interactive and lively." This file records what was chosen and why. Code lives in `src/app/globals.css` (tokens, motion) and `src/components/ui/*` (the kit).

## Direction: board and marigold

A coaching centre is a classroom with a business behind it. The visual language comes from the room itself, not from generic SaaS:

- **Board green** is the structure colour (sidebar, login panel, primary buttons): the deep green of a classroom board. It reads as trustworthy and academic, and it is nowhere near the purple/indigo gradient that most dashboards use. The previous theme was indigo with amber; indigo is exactly the colour a template would pick.
- **Marigold** is the chalk accent (active-page marker, count badges, the logo tile, "on track" ticks). It is Indian (the festival flower), warm and high-energy against green, and it is used sparingly: the one memorable colour.
- **Red pen** (`bad`) is only for marks that need attention: overdue, absent, errors. A teacher's red pen is the one place red is natural.
- **The tick** is the motif: the logo carries a small tick (a teacher's mark of a correct answer), the empty state draws a ticked sheet, the login panel shows a report card with an "On track" tick. One idea, repeated lightly, instead of decoration everywhere.
- Surfaces are a cool green-tinted paper (`#f1f6f4`), not warm cream: warm cream with a terracotta accent is the current AI default and would have undone the point.

## Colour tokens

Names are unchanged from before (`brand`, `ink`, `surface`, ...) so every existing utility class re-themed at once. Light values / dark values:

| Token | Light | Dark | Use |
|---|---|---|---|
| `background` | #f1f6f4 | #08130f | page |
| `surface` / `surface-2` | #fff / #f7faf9 | #0f1f1b / #132722 | cards, table header |
| `foreground` | #0f2420 | #e5f1ee | text |
| `muted` | #4f655f | #94afa7 | secondary text |
| `line` | #d9e4df | #1f3832 | borders |
| `ink`, `ink-2`, `ink-soft` | #0b2e2a, #12413b, #a9c7bf | #050f0e, #0d1f1c, #8fb0a7 | sidebar and login panel (always dark) |
| `brand`, `brand-hover`, `brand-tint`, `brand-fg` | #0e6b5c, #0a5649, #e1f2ee, #fff | #3fbfa5, #5ad0b8, #123029, #04201b | actions, links, focus |
| `accent`, `accent-tint` | #f5b301, #fff3cc | #f5b301, #2c2410 | marigold |
| `ok` / `warn` / `bad` (+ `-tint`) | #17693d / #8f5400 / #bf2a2a | #52cc8c / #f1b24e / #ff7d77 | status |

Contrast, computed (WCAG AA needs 4.5:1 for text): foreground on background 14.9:1 light / 16.3:1 dark; muted on background 5.7:1 / 8.1:1; white on brand 6.4:1 (light), `brand-fg` on brand 7.5:1 (dark); ink on marigold 7.9:1; sidebar text `ink-soft` on `ink` 8.1:1; status text on its tint 5.0:1 or better in light and 6.6:1 or better in dark (the lowest is `bad` on `bad-tint`, 5.0:1). The danger button uses `brand-fg` text so it is 5.9:1 in light and passes in dark too. The axe e2e (serious and critical must be zero) covers the main screens. Focus is a 2 px brand outline with offset, plus a 3 px soft ring on form fields (visible against both backgrounds).

### Dark mode and its memory
Three layers, no script and no flash: (1) with no choice, `@media (prefers-color-scheme: dark)` applies the dark tokens; (2) the toggle in the profile menu writes the `gc_theme` cookie (one year, per device) and sets `data-theme` on `<html>`; (3) the server reads the cookie, so the first paint is already right. The student home (no JavaScript) switches theme with a plain form posting to `/api/session/theme`.

## Type
- **Bricolage Grotesque 700** for headings (`h1-h3`), big numbers and the wordmark. A characterful grotesque with slightly quirky letterforms: it feels like a printed prospectus, not a dashboard. One weight file only.
- **Figtree (variable)** for everything else: open, friendly, very legible at 14 px on cheap phones. One variable file.
- Both are self-hosted by `next/font` (no request to Google at runtime). Devanagari still falls back to the system face (Noto Sans Devanagari, Nirmala UI) so there is no 120 KB download for text the app barely shows.
- Scale: 11 / 12 / 14 (body) / 16 / 18 / 24 / 28 (page title) / 30 (stat number) / 48 (login hero). Headings use `text-wrap: balance`, tracking -0.015em. Section labels are sentence case, not tracked-out capitals.

## Shape, depth, space
- Radius: 12 px controls (`rounded-xl`), 16 px cards (`rounded-2xl`), full for pills and avatars. Spacing on the Tailwind 4 px grid; page padding 16 / 24 / 32 by breakpoint.
- Elevation: `shadow-card` (resting, a hair of ink-green) and `shadow-pop` (menus, toasts, dialogs, hovered lifts). Dark mode uses black shadows.

## Motion (all CSS, all off under `prefers-reduced-motion`)
Purposeful only: things that answer an action or explain a change.
- Press: buttons scale to 0.97 on `:active` (`.press`). Hover: cards that are interactive lift 2 px (`.lift`).
- Pending: spinner in the button, `aria-busy`, disabled. Navigation: a 3 px marigold progress bar at the top starts on click and ends when the route changes.
- Enter: dialogs spring in (`gc-pop`), drawers slide, toasts pop; pages cross-fade through a React `ViewTransition` where the browser supports it; stat numbers count up once; rings and sparklines draw themselves once.
- Not used: scroll reveals, per-section fade-up, floating decoration. The reduced-motion rule sets every duration to ~0 and the e2e asserts it.

## Components (`src/components/ui/`)
Button (variants primary / accent / secondary / ghost / danger; sizes sm / md / lg; `loading`, auto-pending inside forms), SubmitButton, IconButton (label required), Card, Panel, Badge/Pill, Tabs (arrow-key roving), Dialog (native `<dialog>`: focus trap, Escape, inert background), Drawer (same, left / right / bottom), ConfirmDialog, Toaster + `toast`, Skeleton / SkeletonPanel, EmptyState, Table (sticky header; phone card mode with per-cell labels), Field / Input / Select / Textarea (`aria-invalid` red state, hint, announced error), Avatar, ProgressRing, Sparkline, StatTile + CountUp, ActionForm, FormMessage. The shell lives in `src/components/shell.tsx` and `src/components/shell/*`.

## Rules for new screens
1. Use `PageHeader` for the title row (it stacks on phones). 2. Use `Table` with `label`s on cells rather than a bespoke grid. 3. Every form: `useActionState` + `FormMessage` + `Button loading={pending}`, or `ActionForm` for plain toggles. 4. Never use optimistic updates for money. 5. Never add `user-scalable=no`. 6. Colours come from tokens only; no `text-white`/`bg-white` except on the always-dark ink panels.
