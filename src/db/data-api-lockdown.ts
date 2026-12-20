/**
 * Supabase Data API lockdown (R9 H6). The app connects as the table owner and never through the Data API, so the API roles
 * (`anon`, `authenticated`) must be able to do nothing: row level security on every table (no policies = deny all), no table, sequence
 * or function privileges, and no default privileges that would hand the next table over. This is applied by migration 0024 and again
 * after every migrate run (scripts/migrate.ts) so tables added by later migrations are covered, and checked read-only by
 * scripts/check-data-api.ts, which fails the release when anything is open.
 */

/** Idempotent. Safe on plain Postgres (no API roles): then it only switches row level security on. */
export const LOCKDOWN_SQL = `DO $lockdown$
DECLARE
  t record;
  f record;
  api_roles text[];
  r text;
  grantees text;
BEGIN
  SELECT coalesce(array_agg(rolname::text ORDER BY rolname), '{}') INTO api_roles FROM pg_roles WHERE rolname IN ('anon', 'authenticated');

  FOR t IN SELECT n.nspname, c.relname, c.relowner FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname IN ('public', 'drizzle') AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity LOOP
    -- R14 (RI-01): a table this role does not own (and is not a member of the owner of) cannot be altered. Skip it with a warning that names it; the read-only gate
    -- (checkDataApi) then fails with the owner's name, so the release stops with a clear instruction instead of aborting half-way through a migration.
    IF NOT pg_has_role(current_user, t.relowner, 'USAGE') THEN
      RAISE WARNING 'lockdown: % is owned by %, not by %; row level security was not switched on', format('%I.%I', t.nspname, t.relname), pg_get_userbyid(t.relowner), current_user;
      CONTINUE;
    END IF;
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', t.nspname, t.relname);
  END LOOP;

  IF cardinality(api_roles) = 0 THEN RETURN; END IF;
  SELECT string_agg(quote_ident(x), ', ') INTO grantees FROM unnest(api_roles) AS x;

  BEGIN EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %s', grantees); EXCEPTION WHEN insufficient_privilege THEN RAISE WARNING 'lockdown: some table grants could not be revoked by %', current_user; END;
  BEGIN EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %s', grantees); EXCEPTION WHEN insufficient_privilege THEN RAISE WARNING 'lockdown: some sequence grants could not be revoked by %', current_user; END;
  BEGIN EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM %s', grantees); EXCEPTION WHEN invalid_schema_name THEN NULL; END;
  FOREACH r IN ARRAY ARRAY['PUBLIC'] || api_roles LOOP
    FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e') LOOP
      BEGIN
        IF r = 'PUBLIC' THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
        ELSE EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f.sig, r); END IF;
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    END LOOP;
  END LOOP;

  -- Tables, sequences and functions created later must not be handed to the API roles either (current role, and the usual Supabase owners).
  FOREACH r IN ARRAY ARRAY[current_user::text, 'postgres', 'supabase_admin'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      BEGIN
        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM %s', r, grantees);
        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %s', r, grantees);
        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %s', r, grantees);
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    END IF;
  END LOOP;

  -- Best effort (needs a role allowed to create event triggers, which Supabase's postgres role may not be): switch row level security on for every table created
  -- later, even outside this repo's migrations. Where it is not allowed, scripts/migrate.ts re-applies this block after every run and fails the release if anything is open.
  BEGIN
    EXECUTE $fn$CREATE OR REPLACE FUNCTION public.r9_rls_on_new_tables() RETURNS event_trigger LANGUAGE plpgsql AS $body$
      DECLARE c record;
      BEGIN
        FOR c IN SELECT object_identity FROM pg_event_trigger_ddl_commands() WHERE command_tag = 'CREATE TABLE' AND schema_name = 'public' LOOP
          EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', c.object_identity);
        END LOOP;
      END $body$ $fn$;
    EXECUTE 'REVOKE ALL ON FUNCTION public.r9_rls_on_new_tables() FROM PUBLIC';
    IF NOT EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname = 'r9_rls_on_new_tables') THEN
      EXECUTE 'CREATE EVENT TRIGGER r9_rls_on_new_tables ON ddl_command_end WHEN TAG IN (''CREATE TABLE'') EXECUTE FUNCTION public.r9_rls_on_new_tables()';
    END IF;
  EXCEPTION WHEN insufficient_privilege OR feature_not_supported OR undefined_function THEN NULL;
  END;
END
$lockdown$;`;

export type Violation = { kind: "rls_off" | "table_grant" | "sequence_grant" | "function_grant" | "default_acl"; object: string; detail: string };
export type DataApiReport = { apiRoles: string[]; violations: Violation[]; warnings: string[] };

type Row = Record<string, unknown>;
type Runner = (query: string) => Promise<Row[]>;

/** Read-only: inspects catalogs only and changes nothing. */
export async function checkDataApi(run: Runner): Promise<DataApiReport> {
  const roles = (await run(`select rolname::text r from pg_roles where rolname in ('anon','authenticated') order by 1`)).map((x) => String(x.r));
  const violations: Violation[] = [];
  const warnings: string[] = [];

  for (const x of await run(`select n.nspname::text s, c.relname::text t, pg_get_userbyid(c.relowner)::text o, pg_has_role(current_user, c.relowner, 'USAGE') as mine, current_user::text me
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname in ('public','drizzle') and c.relkind in ('r','p') and not c.relrowsecurity order by 1, 2`)) {
    violations.push({ kind: "rls_off", object: `${x.s}.${x.t}`, detail: x.mine ? "row level security is off" : `row level security is off and the table is owned by ${x.o}, not ${x.me}: run ALTER TABLE ${x.s}.${x.t} ENABLE ROW LEVEL SECURITY as ${x.o}, or migrate as the owner` });
  }
  if (roles.length === 0) {
    warnings.push("no anon/authenticated roles on this database (not Supabase): grant checks skipped, row level security still required");
    return { apiRoles: roles, violations, warnings };
  }
  const list = roles.map((r) => `'${r}'`).join(",");

  for (const x of await run(`select r.r::text role, n.nspname::text s, c.relname::text t,
        concat_ws(',', case when has_table_privilege(r.r, c.oid, 'SELECT') then 'SELECT' end,
          case when has_table_privilege(r.r, c.oid, 'INSERT') then 'INSERT' end,
          case when has_table_privilege(r.r, c.oid, 'UPDATE') then 'UPDATE' end,
          case when has_table_privilege(r.r, c.oid, 'DELETE') then 'DELETE' end,
          case when has_table_privilege(r.r, c.oid, 'TRUNCATE') then 'TRUNCATE' end,
          case when has_table_privilege(r.r, c.oid, 'REFERENCES') then 'REFERENCES' end,
          case when has_table_privilege(r.r, c.oid, 'TRIGGER') then 'TRIGGER' end) p
      from unnest(array[${list}]) as r(r) cross join pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname in ('public','drizzle') and c.relkind in ('r','p','v','m') order by 1, 2, 3`)) {
    if (x.p) violations.push({ kind: "table_grant", object: `${x.s}.${x.t}`, detail: `${x.role} has ${x.p}` });
  }
  for (const x of await run(`select r.r::text role, c.relname::text t from unnest(array[${list}]) as r(r) cross join pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'S' and has_sequence_privilege(r.r, c.oid, 'USAGE,SELECT,UPDATE') order by 1, 2`)) {
    violations.push({ kind: "sequence_grant", object: `public.${x.t}`, detail: `${x.role} can use the sequence` });
  }
  for (const x of await run(`select r.r::text role, p.oid::regprocedure::text sig from unnest(array[${list}]) as r(r) cross join pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e') and has_function_privilege(r.r, p.oid, 'EXECUTE') order by 1, 2`)) {
    violations.push({ kind: "function_grant", object: String(x.sig), detail: `${x.role} can execute it` });
  }
  // Supabase keeps default privileges for supabase_admin that a project role cannot revoke. They only matter if supabase_admin creates objects in public,
  // so they are a warning (not a failure) only while all of these hold: we cannot act as supabase_admin, it owns no table/view/sequence in public,
  // and the r9_rls_on_new_tables event trigger is installed and enabled (any later table gets row level security, which denies the API roles by default).
  const [m] = await run(`select exists (select 1 from pg_roles where rolname = 'supabase_admin') as present,
      coalesce((select pg_has_role(current_user, 'supabase_admin', 'USAGE') from pg_roles where rolname = 'supabase_admin'), false) as can_act,
      exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_roles r on r.oid = c.relowner where n.nspname = 'public' and r.rolname = 'supabase_admin') as owns,
      coalesce((select evtenabled <> 'D' from pg_event_trigger where evtname = 'r9_rls_on_new_tables'), false) as trig`);
  const adminMitigated = Boolean(m?.present) && !m?.can_act && !m?.owns && Boolean(m?.trig);
  for (const x of await run(`select pg_get_userbyid(d.defaclrole)::text owner, d.defaclobjtype::text kind, a.grantee::regrole::text grantee
      from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace, lateral aclexplode(d.defaclacl) a
      where n.nspname = 'public' and a.grantee::regrole::text in (${list}) order by 1, 2, 3`)) {
    if (x.owner === "supabase_admin" && adminMitigated) {
      warnings.push(`default privileges of supabase_admin (${x.kind}) would grant new objects to ${x.grantee}; not revocable by this role. Mitigated: supabase_admin owns nothing in public and r9_rls_on_new_tables is enabled`);
      continue;
    }
    violations.push({ kind: "default_acl", object: `default privileges of ${x.owner} (${x.kind})`, detail: `would grant new objects to ${x.grantee}; fix as ${x.owner}: ALTER DEFAULT PRIVILEGES FOR ROLE ${x.owner} IN SCHEMA public REVOKE ALL ON ${x.kind === "r" ? "TABLES" : x.kind === "S" ? "SEQUENCES" : "FUNCTIONS"} FROM ${x.grantee}` });
  }
  const [usage] = await run(`select ${roles.map((r) => `has_schema_privilege('${r}', 'public', 'USAGE') as "${r}"`).join(", ")}`);
  const open = roles.filter((r) => usage?.[r]);
  if (open.length) warnings.push(`${open.join(", ")} can still use schema public (harmless with the rules above; for defence in depth also remove "public" from the exposed schemas, or turn the Data API off, in Supabase > Project Settings > API)`);
  return { apiRoles: roles, violations, warnings };
}

export function formatReport(rep: DataApiReport): string {
  const lines = [`Data API roles found: ${rep.apiRoles.join(", ") || "none"}`];
  for (const v of rep.violations) lines.push(`FAIL ${v.kind}: ${v.object} - ${v.detail}`);
  for (const w of rep.warnings) lines.push(`WARN ${w}`);
  lines.push(rep.violations.length ? `${rep.violations.length} problem(s): the Data API is NOT locked down` : "OK: the Data API is locked down");
  return lines.join("\n");
}
