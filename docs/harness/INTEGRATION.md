# Harness integration branch (harness-int)

Base: `r9-int` (migration journal idx 22 to 25). Merged with `--no-ff`, in order: h01-core, h02-runtime, h03-artifacts (fa2fd22), h05-metrics (b879bdf), h09-workspace (2929dcd), h14-evals. h04-research and r9-gate are not merged.

## Migrations (plan A.4)

The harness SQL packets are now journaled Drizzle migrations (the old `drizzle/harness/*.sql` folder is gone). All are idempotent and apply on top of r9's 0025.

| idx | when | file | packet |
|---|---|---|---|
| 26 | 1796600001000 | 0026_h02_runs.sql | WP-02 runs, steps, events, effects, usage, budgets, gate |
| 27 | 1796600001100 | 0027_h03_artifacts.sql | WP-03 artifacts (bytes in Postgres) and artifact budget |
| 28 | 1796600001200 | 0028_h05_fee_reminder_log.sql | WP-05 fee reminder log |
| 30 | 1796600001400 | 0030_h11_schedules.sql | WP-11 schedules, schedule runs, one notification kind |

Snapshots exist only up to 0021; 0022 and later are hand-written SQL (the gate's ledger check says so). `src/db/migrations.generated.ts` is rebuilt by `scripts/embed-migrations.ts`.

## Dormant in production

`HARNESS_ENABLED` must be exactly `1` for anything to run (`src/server/harness/core/enabled.ts`). With the default environment every run route, the artifact download route and the workspace page answer 404, the server actions refuse, and the nav entry and home strip are hidden. Even when on, a run needs a registered step executor (none exists in Release 1) or the demo executor, which needs `HARNESS_DEMO_EXECUTOR=1`, `HARNESS_DEMO_LOCAL=1`, no Vercel metadata, a loopback `gc_demo*` database and the `gc-harness-demo-fixture` database comment. Test: `tests/unit/harness/dormant.test.ts`.

## Not in Release 1

WP-05 report delivery. `authorizeReportDelivery` is unwired, and the two report tools moved out of the tool manifest to `src/server/harness/analysis/report-tools.deferred.ts` (not a `*.tool.ts` file, so `npm run gen:tools` does not list them). `tests/unit/harness/int-manifest.test.ts` asserts they stay out; `int-reports-render.test.ts` keeps the report-to-PDF/CSV pipeline sound for later.
