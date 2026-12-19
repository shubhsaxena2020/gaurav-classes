# WP-09 Workspace-lite

## What it is
A `Workspace` page at `/harness` (nav entry "Workspace", staff roles with `assistant.use`). English only.
- Skill-form launcher: "Weekly test paper", "Fee and attendance report", "Needs attention". A skill is data (`src/components/harness/workspace/skills.ts`): typed fields, a permission, and a step list. The server action `launchSkillAction` validates the values, re-checks the skill's permission against the signed-in role and compiles the plan itself (the browser never sends a plan). A teacher sees only the test skill.
- Recent runs list with plain-English status; only the caller's own runs.
- Run view: step timeline, live region for screen readers, Confirm card, Cancel and Resume, result card, offline notice, emergency-stop banner.
- Mobile first at 390 px: the run takes the screen, "All skills" goes back; no horizontal overflow (tested).

## One event path
The run view reads ONLY `HarnessEventSchema` events from `POST /api/harness/runs/poll` (WP-02): 3 s while something moves, backing off by the server's `pollAfterMs`, doubling to 30 s on failure. No SSE, no second card or event protocol. `reducer.ts` folds envelopes in `seq` order: duplicates are dropped, a gap is flagged and not applied, an invalid envelope is counted and never rendered. All text is rendered as React text (no HTML), so a message cannot inject markup.
The browser also calls `advance` (and `resume` after a pause) for the run it is watching; nothing runs unless a signed-in browser asks.

## Confirm card (Codex C-02, C-03)
`needs_confirm` raises `confirm.required` (pendingId, title, expiresAt). The card lists the lines of the `message` event(s) the step sent just before asking: that is "exactly what will change". Confirm POSTs `resume` with `{confirm:true, pendingId}`; the server re-loads authority at resume, at the advance claim, at the step, and the demo step re-checks the write permission again right before it acts. No "trust this content" checkbox exists. Cancel run ends the run with nothing saved.

## Demo executor (local only)
`src/server/harness/workspace/demo-executor.ts`, registered by `wiring.ts` ONLY when `HARNESS_DEMO_EXECUTOR=1` and `VERCEL_ENV !== "production"`. It emits `step.progress` and `message` events, asks once for confirmation, and writes nothing to centre data (fixed fictional figures marked "Demo data"). Optional `HARNESS_DEMO_DELAY_MS` (0 to 5000, default 450). Not set in any deployed environment.

## Run it
1. Postgres with the app schema, `drizzle/harness/h02_runs.sql` and demo data (`npm run db:seed-demo`).
2. `HARNESS_DEMO_EXECUTOR=1 HARNESS_DEMO_DELAY_MS=300 DATABASE_URL=... AUTH_SECRET=... npx next start -p 3217`
3. `PW_PORT=3217 PW_GPU=1 npx playwright test tests/e2e/harness-09.spec.ts --workers=2`
4. Unit: `npx vitest run tests/unit/harness/workspace --maxWorkers=2`; the Postgres-backed file runs when `TEST_PG_URL` is set.

## Limits and notes
- No emergency-stop toggle in this UI; the owner uses `POST /api/harness/runs/gate`.
- Event details are bounded by the contract (messages 8000 chars, titles 500).
- Skills here compile to `demo.<skill>.<step>` step names. Real executors replace the demo executor; the form, plan and events stay the same.
- Screenshots: `docs/screenshots/harness/09-*.png`.

## Review round r10 (H9-01..H9-26): what changed

Environment: the demo executor needs `HARNESS_DEMO_EXECUTOR=1` AND `HARNESS_DEMO_LOCAL=1`, no Vercel variables, and a `DATABASE_URL` on localhost. Without it the Workspace shows an unavailable state, the nav item is hidden and the start route returns 503. The demo is a simulation: nothing is written to centre data. Run the e2e with `H09_E2E=1 PW_PORT=<port> PW_GPU=1 --workers=1`.

- Start route accepts only `{skillId, values}`. A posted plan is refused (400 `plan_not_admitted`); the skill's permission is re-checked on fresh authority.
- Approvals: `confirm.required` carries typed `changes: {label,value}[]` and a DB-clock `expiresAt` (10 min). The `pendingId` is a hash of run, step and changes. Resume must send exactly `{confirm:true, pendingId}`; anything else is `invalid_answer` with no state change; an expired approval ends the run (`approval_expired`).
- Runtime contract changes (WP-02): `Outcome.needs_confirm.changes?`, `confirm.required.data.changes?`, `ResumeResult` reasons `invalid_answer`/`expired`, `ctx.checkpoint(perm?)`, effect `perm?`, gate-first lock order in guarded/finish/begin, `AI_AGENT_DISABLED` counts as engaged, `pollRuns` option `canView`, `retireOverdue` on start, unique step ids in `StartRunSchema`.
- Polling: single in-flight poll with abort and deadline, stable backoff, no auto-resume of paused runs (Resume is a person's click), views break on gap or invalid events and can be reloaded, 401/403 wipes the page.
