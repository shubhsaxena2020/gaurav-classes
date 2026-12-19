-- WP-03 artifacts. Additive and idempotent (safe on a clean DB and on a re-run). Not in the drizzle journal: the coordinator integrates it.
-- Release 1 stores the file bytes in this table (bytea, hard-capped per row below). There is no object store.
CREATE TABLE IF NOT EXISTS harness_artifacts (
  id text PRIMARY KEY,
  owner_actor_id uuid NOT NULL,
  run_id text NOT NULL,
  purpose text NOT NULL,
  sensitivity text NOT NULL,
  acl jsonb NOT NULL,
  tainted boolean NOT NULL DEFAULT false,
  requires jsonb NOT NULL DEFAULT '[]'::jsonb,
  kind text NOT NULL,
  name text NOT NULL,
  bytes integer NOT NULL,
  sha256 text NOT NULL DEFAULT '',
  content bytea,
  status text NOT NULL DEFAULT 'ready',
  source_perm text NOT NULL DEFAULT '',
  content_kind text NOT NULL DEFAULT 'paper',
  source_kind text,
  source_id text,
  source_stamp text,
  effect_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  deleted_at timestamptz
);
-- An earlier draft of this packet (object-store backed) may already exist. Bring it to the current shape, or refuse if it holds live files.
ALTER TABLE harness_artifacts ADD COLUMN IF NOT EXISTS content bytea;
ALTER TABLE harness_artifacts ADD COLUMN IF NOT EXISTS source_perm text NOT NULL DEFAULT '';
ALTER TABLE harness_artifacts ADD COLUMN IF NOT EXISTS content_kind text NOT NULL DEFAULT 'paper';
ALTER TABLE harness_artifacts ADD COLUMN IF NOT EXISTS source_kind text;
ALTER TABLE harness_artifacts ADD COLUMN IF NOT EXISTS source_id text;
ALTER TABLE harness_artifacts ADD COLUMN IF NOT EXISTS source_stamp text;
ALTER TABLE harness_artifacts ADD COLUMN IF NOT EXISTS effect_key text;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM harness_artifacts WHERE content IS NULL AND status <> 'deleted') THEN
    RAISE EXCEPTION 'harness_artifacts holds object-store files that cannot be carried over; purge them with the previous build first';
  END IF;
END $$;
UPDATE harness_artifacts SET content = ''::bytea WHERE content IS NULL;
ALTER TABLE harness_artifacts ALTER COLUMN content SET NOT NULL;
ALTER TABLE harness_artifacts ALTER COLUMN status SET DEFAULT 'ready';
ALTER TABLE harness_artifacts DROP COLUMN IF EXISTS bucket, DROP COLUMN IF EXISTS storage_key, DROP COLUMN IF EXISTS pinned, DROP COLUMN IF EXISTS pinned_until,
  DROP COLUMN IF EXISTS finalised_at, DROP COLUMN IF EXISTS swept_at, DROP COLUMN IF EXISTS lease_token, DROP COLUMN IF EXISTS lease_until;
DO $$
BEGIN
  -- A ready row always holds exactly `bytes` bytes (1..3 MiB); a tombstone holds none. The database refuses anything else.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'harness_artifacts_content_chk' AND conrelid = 'harness_artifacts'::regclass) THEN
    ALTER TABLE harness_artifacts ADD CONSTRAINT harness_artifacts_content_chk CHECK (
      (status = 'ready' AND bytes BETWEEN 1 AND 3145728 AND octet_length(content) = bytes) OR (status = 'deleted' AND octet_length(content) = 0));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS harness_artifacts_owner_idx ON harness_artifacts (owner_actor_id, status);
CREATE INDEX IF NOT EXISTS harness_artifacts_purge_idx ON harness_artifacts (status, expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS harness_artifacts_effect_key ON harness_artifacts (effect_key);

CREATE TABLE IF NOT EXISTS harness_artifact_budget (
  id text PRIMARY KEY,
  retained_bytes bigint NOT NULL DEFAULT 0,
  cap_bytes bigint NOT NULL,
  month_key text NOT NULL DEFAULT '',
  month_bytes bigint NOT NULL DEFAULT 0,
  month_cap_bytes bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Only the retained cap is seeded (100 MiB: the files now live in the shared database). Monthly period rows ('m:YYYY-MM') are created on demand.
INSERT INTO harness_artifact_budget (id, cap_bytes, month_cap_bytes)
VALUES ('global', 104857600, 0)
ON CONFLICT (id) DO NOTHING;
-- A mid-month upgrade keeps the usage already counted on the legacy global row: seed the current period row from it (once).
INSERT INTO harness_artifact_budget (id, cap_bytes, month_cap_bytes, month_bytes, month_key)
SELECT 'm:' || to_char(now(), 'YYYY-MM'), 629145600, 629145600, month_bytes, to_char(now(), 'YYYY-MM')
FROM harness_artifact_budget WHERE id = 'global' AND month_bytes > 0 AND month_key = to_char(now(), 'YYYY-MM')
ON CONFLICT (id) DO NOTHING;
ALTER TABLE harness_artifact_budget DROP COLUMN IF EXISTS egress_bytes;

-- The files are private rows: only the server's own (owner) database role may touch them. Drop EVERY existing policy, add one RESTRICTIVE
-- deny-all, revoke PUBLIC and every other role's table privileges (CASCADE also removes privileges those roles delegated to others; revoking a
-- table also removes its column privileges), then ASSERT the effective result for every role: no privilege left for anyone but the owner (and
-- superusers and members of the owner role, who cannot be denied), and the owner still has full access.
ALTER TABLE harness_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE harness_artifact_budget ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE
  r record;
  t text;
  sch name := current_schema();
  owner_oid oid;
  privs constant text := 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER';
BEGIN
  FOR r IN SELECT tablename, policyname FROM pg_policies WHERE schemaname = sch AND tablename IN ('harness_artifacts', 'harness_artifact_budget') LOOP
    EXECUTE format('DROP POLICY %I ON %I.%I', r.policyname, sch, r.tablename);
  END LOOP;
  CREATE POLICY harness_artifacts_deny_all ON harness_artifacts AS RESTRICTIVE FOR ALL USING (false) WITH CHECK (false);
  CREATE POLICY harness_artifact_budget_deny_all ON harness_artifact_budget AS RESTRICTIVE FOR ALL USING (false) WITH CHECK (false);
  FOREACH t IN ARRAY ARRAY['harness_artifacts', 'harness_artifact_budget'] LOOP
    SELECT relowner INTO owner_oid FROM pg_class WHERE oid = format('%I.%I', sch, t)::regclass;
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', sch, t);
    FOR r IN SELECT oid, rolname FROM pg_roles WHERE rolname !~ '^pg_' AND oid <> owner_oid LOOP
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I CASCADE', sch, t, r.rolname);
    END LOOP;
    FOR r IN SELECT oid, rolname FROM pg_roles WHERE rolname !~ '^pg_' AND oid <> owner_oid AND NOT rolsuper AND NOT pg_has_role(oid, owner_oid, 'USAGE') LOOP
      IF has_table_privilege(r.oid, format('%I.%I', sch, t)::regclass, privs) OR has_any_column_privilege(r.oid, format('%I.%I', sch, t)::regclass, 'SELECT, INSERT, UPDATE, REFERENCES') THEN
        RAISE EXCEPTION 'role % still holds a privilege on %', r.rolname, t;
      END IF;
    END LOOP;
    IF NOT has_table_privilege(owner_oid, format('%I.%I', sch, t)::regclass, 'SELECT, INSERT, UPDATE, DELETE') THEN
      RAISE EXCEPTION 'the owner of % lost its own access', t;
    END IF;
  END LOOP;
END $$;
