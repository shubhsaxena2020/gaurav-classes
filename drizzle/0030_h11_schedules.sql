-- WP-11 Scheduler. Additive and idempotent. Journal migration 0030 (plan A.4).
-- Tables: harness_schedules, harness_schedule_runs. Plus one in-app notification kind for "a scheduled task finished".

ALTER TYPE "public"."notification_kind" ADD VALUE IF NOT EXISTS 'harness_schedule';--> statement-breakpoint

create table if not exists harness_schedules (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  name text not null check (char_length(name) between 1 and 80),
  -- A code-owned template, never a free plan: what a scheduled run may do is fixed in code (read-only, W0).
  template text not null check (template in ('attendance_digest','fees_digest','attention_digest')),
  rule jsonb not null,
  status text not null default 'active' check (status in ('active','paused','disabled')),
  pause_reason text,
  budget jsonb not null default '{}'::jsonb,
  monthly_run_cap integer not null default 31 check (monthly_run_cap between 1 and 31),
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
  backoff_until date,
  created_day date not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists harness_schedules_owner_idx on harness_schedules (owner_id);
create index if not exists harness_schedules_status_idx on harness_schedules (status);

-- One row per (schedule, slot day). The unique key is what makes a duplicate tick fire a slot exactly once.
create table if not exists harness_schedule_runs (
  id uuid primary key default gen_random_uuid(),
  schedule_id uuid not null references harness_schedules(id) on delete cascade,
  slot_date date not null,
  run_id text,
  state text not null default 'claimed' check (state in ('claimed','started','completed','failed','denied')),
  stop_reason text,
  summary jsonb,
  notified_at timestamptz,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (schedule_id, slot_date)
);
create index if not exists harness_schedule_runs_open_idx on harness_schedule_runs (state);

-- RLS: deny-all, and no Data API grants, in the same file as the tables.
do $$
declare t text;
begin
  foreach t in array array['harness_schedules','harness_schedule_runs'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists deny_all on %I', t);
    execute format('create policy deny_all on %I for all using (false) with check (false)', t);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on %I from anon', t); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on %I from authenticated', t); end if;
  end loop;
end $$;
