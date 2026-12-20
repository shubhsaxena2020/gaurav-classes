# WP-11: scheduled tasks and the external tick (prepared, NOT applied)

## What runs today (no change to vercel.json)
Vercel Hobby allows daily crons only, and the project already uses both daily slots (`/api/cron/keepalive`, `/api/cron/occurrences`). The occurrences cron already calls `dailyTick`, which now also enqueues two harness jobs when `HARNESS_ENABLED=1`:

| Job | What it does |
| --- | --- |
| `harness_schedule_tick` | Fires every due scheduled task (once per slot), drives the runs it started, settles them, notifies the owner in the app. |
| `harness_maintenance` | Calls the retention functions owned elsewhere: run/step purge (WP-02, 30 days), artifact purge (WP-03), schedule history (90 days) and settled usage rows. |

Two more triggers cover a missed daily tick:
- On-page: opening the app makes up that person's own due tasks (once per ten minutes per person per server instance).
- "Run what is due now" on `/harness/schedules`.

`GET /api/cron/harness-tick` runs the same tick directly. It needs `Authorization: Bearer $CRON_SECRET` and returns 401 otherwise, including when `CRON_SECRET` is unset on a deployed server. It does nothing while `HARNESS_ENABLED` is not `1`. Calling it more often is harmless: a slot fires once because `(schedule, slot day)` is a unique row claimed before anything starts.

Scheduled tasks have no time of day. They are daily, weekly or monthly, and fire on the first tick of their day (IST). They are read-only digests (W0): no write tools, no sending, no Confirm cards.

## Optional external ticks (do not apply without the owner's decision)
Replace `<APP_URL>` and keep the secret in the service's own secret store. Never commit it.

1. Supabase `pg_cron` + `pg_net` (needs both extensions enabled on a paid or free project that allows them):
```sql
select cron.schedule('harness-tick', '15 3 * * *',
  $$ select net.http_get(url := '<APP_URL>/api/cron/harness-tick',
       headers := jsonb_build_object('Authorization', 'Bearer ' || current_setting('app.cron_secret'))) $$);
```
2. GitHub Actions (`.github/workflows/harness-tick.yml`):
```yaml
on: { schedule: [{ cron: "15 3 * * *" }], workflow_dispatch: {} }
jobs:
  tick:
    runs-on: ubuntu-latest
    steps:
      - run: curl -fsS -H "Authorization: Bearer ${{ secrets.CRON_SECRET }}" "<APP_URL>/api/cron/harness-tick"
```
3. cron-job.org: one job, GET `<APP_URL>/api/cron/harness-tick`, custom header `Authorization: Bearer <secret>`, once a day.

## Switching it on
Set `HARNESS_ENABLED=1` only after the gate checklist in `docs/harness/INTEGRATION.md`. With it off, no schedule can be created or run, no job is enqueued, and the page returns not found.

## Safety summary
- Plans come from code-owned templates (`attendance_digest`, `fees_digest`, `attention_digest`); a schedule row stores a template name, never steps.
- W0 is checked when saving, when starting, and again on freshly loaded authority at every step.
- Same engine as chat runs: leases, budgets, fencing, the emergency gate (it stops the tick before any slot is claimed) and `AI_AGENT_DISABLED`.
- Owner turned off or demoted: the schedule pauses (`owner_denied`). Five failures in a row: it pauses (`too_many_failures`); backoff is 1, 2, 4 days up to a week.
- Per-schedule limits: a monthly run cap and a step budget; paid calls are fixed at zero.
