-- WP-12 memory, uploads (file understanding) and import-mapping stage keys. Additive and idempotent.
-- Numbered 0032 because 0030 and 0031 are taken by other branches; the integrator renumbers the journal idx at merge (plan A.4).
-- Tables: harness_memory (typed preferences + inert notes, staff only), harness_uploads (EXTRACTED text only, never the file bytes),
--         harness_upload_stages (idempotency keys for staging a mapped upload as a normal import review).

create table if not exists harness_memory (
  id text primary key check (id ~ '^mem_[0-9a-f-]{36}$'),
  scope text not null check (scope in ('user','centre')),
  owner_actor uuid not null,
  kind text not null check (kind in ('pref','note')),
  key text not null check (char_length(key) between 1 and 40),
  value text not null check (char_length(value) between 1 and 200),   -- screened for secrets and phone numbers before insert; rendered only as a quoted data line
  value_sha256 text not null check (value_sha256 ~ '^[0-9a-f]{64}$'),
  status text not null default 'active' check (status in ('active','retired')),
  action_id text unique,                                                -- the Confirm action that created it: a retried confirm cannot double-insert
  source_run_id text,                                                   -- provenance only; no FK so a run purge never deletes memory
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  retired_at timestamptz,
  retired_by uuid,
  superseded_by text,
  tsv tsvector generated always as (to_tsvector('english', value)) stored,
  check (scope = 'user' or kind = 'pref'),                              -- centre memory is typed preferences only
  check ((kind = 'note') = (key = 'note')),
  check ((status = 'retired') = (retired_at is not null))
);
create unique index if not exists harness_memory_user_pref_uq on harness_memory (owner_actor, key) where status = 'active' and kind = 'pref' and scope = 'user';
create unique index if not exists harness_memory_centre_pref_uq on harness_memory (key) where status = 'active' and kind = 'pref' and scope = 'centre';
create index if not exists harness_memory_owner_idx on harness_memory (owner_actor, status);
create index if not exists harness_memory_expiry_idx on harness_memory (expires_at);
create index if not exists harness_memory_tsv_idx on harness_memory using gin (tsv);

create table if not exists harness_uploads (
  id text primary key check (id ~ '^upl_[0-9a-f-]{36}$'),
  owner_actor uuid not null,
  name text not null check (char_length(name) between 1 and 120),
  kind text not null check (kind in ('csv','text','xlsx','docx','pptx','image')),
  bytes integer not null check (bytes between 1 and 3145728),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  text text not null check (char_length(text) <= 1000000),               -- UNTRUSTED extracted text; never a prompt line, never HTML
  text_version integer not null default 1 check (text_version >= 1),
  needs_review boolean not null default false,                           -- OCR output waits for a person to confirm the exact version
  reviewed_version integer,
  reviewed_by uuid,
  reviewed_at timestamptz,
  pages integer not null default 1 check (pages >= 0),
  warnings jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  tsv tsvector generated always as (to_tsvector('english', left(text, 200000))) stored,
  unique (owner_actor, sha256)
);
create index if not exists harness_uploads_owner_idx on harness_uploads (owner_actor, created_at);
create index if not exists harness_uploads_expiry_idx on harness_uploads (expires_at);
create index if not exists harness_uploads_tsv_idx on harness_uploads using gin (tsv);

create table if not exists harness_upload_stages (
  stage_key text primary key check (stage_key ~ '^[0-9a-f]{64}$'),
  upload_id text not null references harness_uploads(id) on delete cascade,
  import_id uuid,
  created_by uuid not null,
  created_at timestamptz not null default now()
);
create index if not exists harness_upload_stages_upload_idx on harness_upload_stages (upload_id);

-- Effective denial (same block as 0029): RLS forced for the owner, one RESTRICTIVE deny-all policy, grants revoked from PUBLIC/anon/authenticated.
do $$
declare t text; p record;
begin
  foreach t in array array['harness_memory','harness_uploads','harness_upload_stages'] loop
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
