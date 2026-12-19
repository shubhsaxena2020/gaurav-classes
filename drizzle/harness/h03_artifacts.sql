-- WP-03 artifacts. FRESH INSTALL ONLY: no harness table has ever been deployed, so there is nothing to upgrade. The packet is safe to re-run
-- on its own output, and it refuses (raises) if it finds either table in any other shape. Not in the drizzle journal: the coordinator integrates it.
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
  content bytea NOT NULL,
  status text NOT NULL DEFAULT 'ready',
  source_perm text NOT NULL DEFAULT '',
  content_kind text NOT NULL DEFAULT 'paper',
  source_kind text,
  source_id text,
  source_stamp text,
  effect_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  deleted_at timestamptz,
  -- A ready row always holds exactly `bytes` bytes (1..3 MiB); a tombstone holds none. The database refuses anything else.
  CONSTRAINT harness_artifacts_content_chk CHECK (
    (status = 'ready' AND bytes BETWEEN 1 AND 3145728 AND octet_length(content) = bytes) OR (status = 'deleted' AND octet_length(content) = 0))
);

CREATE TABLE IF NOT EXISTS harness_artifact_budget (
  id text PRIMARY KEY,
  retained_bytes bigint NOT NULL DEFAULT 0,
  cap_bytes bigint NOT NULL,
  month_key text NOT NULL DEFAULT '',
  month_bytes bigint NOT NULL DEFAULT 0,
  month_cap_bytes bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Fail clearly on any pre-existing table that is not exactly this shape (an earlier draft, a hand-made table).
DO $$
DECLARE
  art text[] := ARRAY['acl','bytes','content','content_kind','created_at','deleted_at','effect_key','expires_at','id','kind','name','owner_actor_id','purpose','requires','run_id','sensitivity','sha256','source_id','source_kind','source_perm','source_stamp','status','tainted'];
  bud text[] := ARRAY['cap_bytes','id','month_bytes','month_cap_bytes','month_key','retained_bytes','updated_at'];
BEGIN
  IF (SELECT array_agg(attname::text ORDER BY attname::text) FROM pg_attribute WHERE attrelid = 'harness_artifacts'::regclass AND attnum > 0 AND NOT attisdropped) IS DISTINCT FROM art
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'harness_artifacts_content_chk' AND conrelid = 'harness_artifacts'::regclass) THEN
    RAISE EXCEPTION 'harness_artifacts exists with an unexpected shape; this packet is for a fresh install only';
  END IF;
  IF (SELECT array_agg(attname::text ORDER BY attname::text) FROM pg_attribute WHERE attrelid = 'harness_artifact_budget'::regclass AND attnum > 0 AND NOT attisdropped) IS DISTINCT FROM bud THEN
    RAISE EXCEPTION 'harness_artifact_budget exists with an unexpected shape; this packet is for a fresh install only';
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS harness_artifacts_owner_idx ON harness_artifacts (owner_actor_id, status);
CREATE INDEX IF NOT EXISTS harness_artifacts_purge_idx ON harness_artifacts (status, expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS harness_artifacts_effect_key ON harness_artifacts (effect_key);
-- Retained cap 50 MiB: the files live in the shared database (about 500 MB on the free plan). Monthly period rows ('m:YYYY-MM') are created on demand.
INSERT INTO harness_artifact_budget (id, cap_bytes, month_cap_bytes)
VALUES ('global', 52428800, 0)
ON CONFLICT (id) DO NOTHING;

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
