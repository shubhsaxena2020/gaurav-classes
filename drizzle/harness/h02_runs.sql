-- WP-02 Runtime. Additive and idempotent. Not in the drizzle journal: the coordinator integrates it (plan A.4).
-- Tables: harness_runs, harness_steps, harness_events, harness_effects, harness_usage, harness_budgets, harness_gate.

create table if not exists harness_runs (
  id text primary key check (id ~ '^run_[0-9a-f-]{36}$'),
  actor_id uuid not null,
  purpose text not null,
  mode text not null default 'chat' check (mode in ('chat','scheduled','quarantine')),
  input_refs jsonb not null default '[]'::jsonb,
  status text not null check (status in ('queued','running','paused','awaiting_input','completed','failed','cancelled','killed','budget_exceeded','deadline','hop_cap','denied')),
  stop_reason text,
  plan jsonb not null,
  cursor integer not null default 0,
  generation integer not null default 0,
  lease_owner text,
  lease_until timestamptz,
  hops integer not null default 0,
  max_hops integer not null check (max_hops between 1 and 100),
  steps_left integer not null check (steps_left >= 0),
  model_left integer not null check (model_left >= 0),
  pro_left integer not null check (pro_left >= 0),
  web_left integer not null check (web_left >= 0),
  deadline_at timestamptz not null,
  event_seq integer not null default 0,
  resume_count integer not null default 0,
  pending jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists harness_runs_actor_status_idx on harness_runs (actor_id, status);
create index if not exists harness_runs_status_updated_idx on harness_runs (status, updated_at);

create table if not exists harness_steps (
  run_id text not null references harness_runs(id) on delete cascade,
  idx integer not null check (idx >= 0),
  step_id text not null,
  state text not null default 'pending' check (state in ('pending','started','done','failed')),
  attempts integer not null default 0,
  gen integer not null default 0,
  outcome jsonb,
  error text,
  started_at timestamptz,
  finished_at timestamptz,
  primary key (run_id, idx)
);

create table if not exists harness_events (
  run_id text not null references harness_runs(id) on delete cascade,
  seq integer not null check (seq >= 1),
  type text not null,
  data jsonb not null,
  at timestamptz not null default now(),
  primary key (run_id, seq)
);

-- Idempotency receipts for effects. `started` = intent recorded, outcome unknown; `committed` = done exactly once.
create table if not exists harness_effects (
  run_id text not null references harness_runs(id) on delete cascade,
  effect_key text not null check (char_length(effect_key) between 1 and 120),
  step_idx integer not null,
  state text not null check (state in ('started','committed','unknown')),
  attempts integer not null default 1,
  gen integer not null default 0,
  result jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (run_id, effect_key)
);

-- Cost ledger: one row per paid call, written as `reserved` BEFORE the call.
create table if not exists harness_usage (
  id bigserial primary key,
  run_id text not null references harness_runs(id) on delete cascade,
  step_idx integer not null,
  kind text not null check (kind in ('model','pro','web')),
  units integer not null check (units > 0),
  state text not null check (state in ('reserved','settled','released','unknown')),
  gen integer not null,
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
-- The IST day bucket the reservation was charged to, so a refund credits exactly that bucket.
alter table harness_usage add column if not exists day text;
create index if not exists harness_usage_run_idx on harness_usage (run_id);

-- Global caps (per IST day and kind). Reservation is a conditional UPDATE, so parallel callers cannot pass the cap together.
create table if not exists harness_budgets (
  scope text primary key,
  cap integer not null check (cap >= 0),
  used integer not null default 0 check (used >= 0 and used <= cap)
);

-- Emergency gate (kill switch): a single row.
create table if not exists harness_gate (
  id integer primary key check (id = 1),
  engaged boolean not null default false,
  reason text,
  set_by uuid,
  set_at timestamptz not null default now()
);
insert into harness_gate (id, engaged) values (1, false) on conflict (id) do nothing;

-- RLS: deny-all, and no Data API grants, in the same file as the tables.
do $$
declare t text;
begin
  foreach t in array array['harness_runs','harness_steps','harness_events','harness_effects','harness_usage','harness_budgets','harness_gate'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists deny_all on %I', t);
    execute format('create policy deny_all on %I for all using (false) with check (false)', t);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on %I from anon', t); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on %I from authenticated', t); end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on sequence harness_usage_id_seq from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on sequence harness_usage_id_seq from authenticated; end if;
end $$;
