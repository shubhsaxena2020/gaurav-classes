-- WP-04 web research. Additive and idempotent. Not in the drizzle journal: the coordinator integrates it (plan A.4).
-- Tables: harness_sources (fetched pages, untrusted text), harness_citations (quote spans + review state), harness_web_cache (24 h provider cache).
-- Requires h02_runs.sql (harness_runs).

create table if not exists harness_sources (
  id text primary key check (id ~ '^src_[0-9a-f-]{36}$'),
  run_id text not null references harness_runs(id) on delete cascade,
  provider text not null check (char_length(provider) between 1 and 32),
  url text not null check (char_length(url) between 1 and 2048),
  final_url text check (final_url is null or char_length(final_url) between 1 and 2048),
  host text not null check (char_length(host) between 1 and 255),
  title text not null check (char_length(title) <= 300),
  body text not null check (char_length(body) <= 200000),   -- UNTRUSTED page text; never rendered as HTML, never a prompt line
  text_sha256 text not null check (text_sha256 ~ '^[0-9a-f]{64}$'),
  bytes integer not null check (bytes >= 0),
  fetched_at timestamptz not null,
  injection_signals jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (run_id, id)
);
create index if not exists harness_sources_run_idx on harness_sources (run_id);

create table if not exists harness_citations (
  id text primary key check (id ~ '^cit_[0-9a-f-]{36}$'),
  run_id text not null references harness_runs(id) on delete cascade,
  source_id text not null,
  claim text not null check (char_length(claim) <= 300),
  quote text not null check (char_length(quote) between 1 and 600),
  start_off integer not null check (start_off >= 0),
  end_off integer not null check (end_off > start_off),
  quote_sha256 text not null check (quote_sha256 ~ '^[0-9a-f]{64}$'),
  source_sha256 text not null check (source_sha256 ~ '^[0-9a-f]{64}$'),
  claim_key text check (claim_key is null or char_length(claim_key) <= 60),
  claim_value text check (claim_value is null or char_length(claim_value) <= 80),
  qualifiers jsonb not null default '[]'::jsonb,
  conflict boolean not null default false,
  review text not null default 'pending' check (review in ('pending','accepted','rejected')),
  reviewed_by uuid,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  check ((review = 'pending') = (reviewed_by is null)),
  -- a citation and its source always belong to the SAME run
  foreign key (run_id, source_id) references harness_sources (run_id, id) on delete cascade
);
create index if not exists harness_citations_run_idx on harness_citations (run_id);
create index if not exists harness_citations_source_idx on harness_citations (source_id);

-- URLs a search returned in a run: the only URLs read_page may open. Bounded, ordered, and removed with the run.
create table if not exists harness_run_urls (
  run_id text not null references harness_runs(id) on delete cascade,
  url text not null check (char_length(url) between 1 and 500),
  seq integer not null check (seq >= 1),
  primary key (run_id, url)
);

-- Cache key = sha256(provider | policy version | options | normalised query or url). Partitioned by construction.
create table if not exists harness_web_cache (
  cache_key text primary key check (cache_key ~ '^[0-9a-f]{64}$'),
  value jsonb not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists harness_web_cache_exp_idx on harness_web_cache (expires_at);

-- Effective denial (H4-18): RLS forced for the owner too, any pre-existing policy removed, one RESTRICTIVE deny-all policy (it vetoes
-- any permissive policy that might be added later), and every grant revoked from PUBLIC, anon and authenticated.
do $$
declare t text; p record;
begin
  foreach t in array array['harness_sources','harness_citations','harness_web_cache','harness_run_urls'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    for p in select policyname from pg_policies where schemaname = current_schema() and tablename = t loop
      execute format('drop policy %I on %I', p.policyname, t);
    end loop;
    execute format('create policy deny_all on %I as restrictive for all using (false) with check (false)', t);
    execute format('revoke all on %I from public', t);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on %I from anon', t); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on %I from authenticated', t); end if;
  end loop;
end $$;
