# WP-10 UI Directions B and C (reduced scope)

## Scope decision
Plan amendment A.5 defers "WP-10 board and skills beyond the launcher" behind measured demand, and A.1 keeps Release 1 to a skill-form launcher on the existing home. The full WP-10 (centre-defined skills in the DB, `drizzle/0030_h10_skills.sql`, top-bar progress chip, bell notifications, `gc_harness_ui` A/B flag with event logging, approvals inbox, run timeline) was therefore NOT built. What was built is the part that needs no new table, no new state machine and no new write path:

- **Runs board** `/harness/runs`: the caller's own runs in four columns (Starting, Running, Needs you, Finished) with counts. It reads `listRecentRuns` (WP-09; owner filter and per-skill permission filter are in the query) and groups the WP-02 status strings (`board-model.ts`). `awaiting_input` and `paused` are "Needs you"; every final status is "Finished" and keeps its plain-English badge from `statusBadge`. Read only: rows are links, there are no buttons, so nothing is approved or written here.
- **Deep link** `/harness?run=<uuid>`: the board opens the run in the workspace. The value is accepted only as a uuid and only if it is one of the caller's listed runs; the Confirm card in the workspace stays the only place anything is approved.
- **Palette**: when the harness is available, Ctrl/Cmd+K shows "Start: <skill>" for each skill the role may use (`skillsFor`, the WP-01/WP-09 skill data) and "Open runs board". Plain links; the form and Confirm card still gate everything. Nav gets a "Runs board" item next to "Workspace".
- **Dev fixture** `/harness/runs/fixture`: sample runs for screenshots; 404 in production, when HARNESS_ENABLED is not 1, and unless `HARNESS_BOARD_FIXTURE=1`.

Everything is behind `HARNESS_ENABLED` (pages call `notFound()` first; nav and palette entries also need `executorAvailable()`).

## Deliberate deviations from the WP-10 section
- Owner sees only their own runs on the board (as in WP-09, "runs are yours alone"); an owner-sees-all view would need new authorisation on the poll route and is part of the deferred work.
- Skills come from the existing launcher data (`workspace/skills.ts`), not a new registry or DB table.

## Tests
- `tests/unit/harness/h10/board-palette.test.ts` (8): status grouping and counts, `?run=` parsing, palette entries per role (teacher sees only the test skill, students and parents none), every shipped skill compiles to a valid `StartRunSchema` plan for each role that may use it, board and fixture pages 404 when dormant, rendered board has labelled columns, correct counts, links and no buttons.
- `tests/e2e/harness-10.spec.ts` (local only, `H10_E2E=1`, dev server on 3210 with `HARNESS_ENABLED=1 HARNESS_BOARD_FIXTURE=1` and the in-memory demo DB): counts, no horizontal scroll at 1280 and 390, keyboard focus reaches a run link with a visible ring, axe WCAG A/AA clean, screenshots.
- Not covered live: the palette entries and the workspace deep link need the demo executor (a loopback `gc_demo*` Postgres with the fixture marker), which was not set up; they are covered by unit tests only.

## Screenshots
`docs/harness/screens-wp10/runs-board-fixture-1280.png`, `-390.png` (sample data), `runs-board-real-1280.png`, `-390.png` (real page, empty database).

## Environment notes
`next dev` under the `node_modules` junction needs a temporary `turbopack.root` (not committed); webpack mode cannot be used because Tailwind v4 here is a Turbopack loader, and visiting `/harness` under webpack fails on `node:crypto` (not investigated, not a WP-10 change).

## Unfinished
Centre-defined skills (DB), top-bar progress chip, completion notifications through the bell, `gc_harness_ui` A/B flag and event log, approvals inbox, run timeline page, owner-sees-all board.
