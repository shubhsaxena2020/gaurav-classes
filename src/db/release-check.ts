/**
 * Pure parts of the production release gate (scripts/check-release.ts), so they can be tested without a database (R14, RI-02).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentConfigFromEnv } from "../server/ai/agent/llm";
import { directGo, isSafeBaseUrl, parseExtraHeaders } from "../server/ai/provider";

export type JournalEntry = { idx: number; when: number; tag: string };
export type LedgerRow = { hash: string; created_at: string | number };

/** The migrations the checked-out release expects: tag, `when` and the sha256 drizzle stores for the file. */
export function expectedMigrations(folder = "drizzle"): (JournalEntry & { hash: string })[] {
  const j = JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as { entries: JournalEntry[] };
  return j.entries.map((e) => ({ ...e, hash: createHash("sha256").update(readFileSync(join(folder, `${e.tag}.sql`), "utf8")).digest("hex") }));
}

/**
 * The ledger must reach the release's head: one row per journal timestamp (from 0022 on, which is what this release adds) with the hash of the file in this checkout,
 * and nothing newer than the head. Returns the problems found.
 */
export function ledgerProblems(expected: (JournalEntry & { hash: string })[], rows: LedgerRow[], fromIdx = 22): string[] {
  const out: string[] = [];
  const byWhen = new Map<number, LedgerRow[]>();
  for (const r of rows) byWhen.set(Number(r.created_at), [...(byWhen.get(Number(r.created_at)) ?? []), r]);
  for (const e of expected) {
    if (e.idx < fromIdx) continue;
    const got = byWhen.get(e.when) ?? [];
    if (!got.length) out.push(`migration ${e.tag} is not in the ledger of the runtime database (run npm run db:migrate before promoting)`);
    else if (got.length > 1) out.push(`migration ${e.tag} appears ${got.length} times in the ledger (two runners applied it)`);
    else if (got[0].hash !== e.hash) out.push(`migration ${e.tag} is in the ledger with a different hash than this checkout (the database was migrated from another version)`);
  }
  const head = Math.max(...expected.map((e) => e.when));
  const newer = rows.filter((r) => Number(r.created_at) > head).length;
  if (newer) out.push(`the ledger has ${newer} migration(s) newer than this release (the database is ahead of this checkout)`);
  return out;
}

/** The AI settings a production release needs. With no AI variable at all, the AI features stay off (reported as a warning, not a failure) unless `requireAi`. */
export function aiProblems(env: NodeJS.ProcessEnv, requireAi = false): { problems: string[]; warnings: string[] } {
  const e = { ...env, NODE_ENV: "production" } as NodeJS.ProcessEnv;
  const problems: string[] = [];
  const warnings: string[] = [];
  if (e.AI_PROVIDER === "demo") {
    problems.push("AI_PROVIDER=demo is set: the demo writer must not run in production");
    return { problems, warnings };
  }
  const any = !!(e.AI_BASE_URL || e.AI_API_KEY || e.AI_MODEL || e.AI_AGENT_MODEL || e.AI_ALLOWED_ORIGINS);
  if (!any) {
    (requireAi ? problems : warnings).push("no AI settings: the assistant, test generator and AI helpers stay offline");
    return { problems, warnings };
  }
  if (!e.AI_BASE_URL) problems.push("AI_BASE_URL is missing");
  if (!e.AI_API_KEY) problems.push("AI_API_KEY (provider key) is missing");
  if (!(e.AI_AGENT_MODEL || e.AI_MODEL)) problems.push("AI_MODEL (or AI_AGENT_MODEL) is missing");
  if (!(e.AI_ALLOWED_ORIGINS ?? "").split(",").some((x) => x.trim())) problems.push("AI_ALLOWED_ORIGINS is empty: in production real AI stays offline until the provider origin is listed (e.g. https://opencode.ai)");
  else if (e.AI_BASE_URL && !isSafeBaseUrl(e.AI_BASE_URL, e)) problems.push("AI_BASE_URL is not https on an origin listed in AI_ALLOWED_ORIGINS (origin only, no path or trailing slash)");
  const headers = parseExtraHeaders(e.AI_EXTRA_HEADERS);
  if (!headers) problems.push("AI_EXTRA_HEADERS is not a JSON object of simple header names and string values");
  else {
    let host = "";
    try { host = new URL(e.AI_BASE_URL ?? "").hostname; } catch { /* reported above */ }
    if (!directGo(e.AI_BASE_URL ?? "") && host.endsWith("opencode.ai") && !Object.keys(headers).some((k) => k.toLowerCase() === "x-opencode-session")) problems.push('AI_EXTRA_HEADERS lacks the x-opencode-session header OpenCode requires (e.g. {"x-opencode-session":"gaurav-classes-{feature}"})');
  }
  if (!problems.length && !agentConfigFromEnv(e)) problems.push("the chat model configuration is not accepted (check AI_BASE_URL, AI_API_KEY, model and headers)");
  return { problems, warnings };
}

export type DbIdentity = { db: string; role: string; addr: string; port: string; sid: string | null };

/**
 * Both URLs must reach the same server (system_identifier) and database, before any other check. A name and a ledger head are not enough: independently migrated
 * copies share both. When the system identifier cannot be read, the check fails closed unless an expected id is pinned and both sides can be matched.
 * `expected` is RELEASE_EXPECTED_DB_ID: "<system_identifier>" or "<system_identifier>/<database>".
 */
export function identityProblems(runtime: DbIdentity, migration: DbIdentity, expected?: string): string[] {
  const out: string[] = [];
  if (!runtime.sid || !migration.sid) out.push("cannot read the server identity (pg_control_system) on one of the URLs, so the runtime and migration URLs cannot be proven to be the same database");
  else if (runtime.sid !== migration.sid) out.push(`the runtime and migration URLs reach different servers (system identifier ${runtime.sid} vs ${migration.sid})`);
  if (runtime.db !== migration.db) out.push(`the runtime and migration URLs use different databases (${runtime.db} vs ${migration.db})`);
  const want = (expected ?? "").trim();
  if (want) {
    const [sid, db] = want.split("/");
    if (runtime.sid !== sid || (db && runtime.db !== db)) out.push(`the runtime database (${runtime.sid ?? "unknown"}/${runtime.db}) is not the pinned RELEASE_EXPECTED_DB_ID (${want})`);
  }
  return out;
}

/** Rows for every public table and every privilege the app needs that the CURRENT role lacks, or where row level security would apply to it. Each privilege is tested alone. */
export const runtimePrivilegeSql = () => `select c.relname::text t, p.priv, not has_table_privilege(current_user, c.oid, p.priv) missing, row_security_active(c.oid) rls
  from pg_class c cross join unnest(array['SELECT','INSERT','UPDATE','DELETE']) as p(priv)
  where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and (not has_table_privilege(current_user, c.oid, p.priv) or row_security_active(c.oid))
  order by 1, 2`;

/**
 * The read-only identity preflight that must pass BEFORE any migration write (`npm run db:preflight`, and scripts/migrate.ts calls it first).
 * It needs only the two identities: both ACTUAL connections (the migration URL and the runtime DATABASE_URL / POSTGRES_URL) must be readable and must equal
 * the independently recorded pin RELEASE_EXPECTED_DB_ID="<system_identifier>/<database>". Everything missing, unreadable or different is a problem (fail closed).
 * It depends on nothing in the schema, so it works on a database still at ledger 0021.
 */
export function preflightProblems(runtime: DbIdentity | null, migration: DbIdentity | null, expected: string | undefined, notes: { runtimeError?: string; migrationError?: string } = {}): string[] {
  const out: string[] = [];
  const want = (expected ?? "").trim();
  if (!want) out.push("RELEASE_EXPECTED_DB_ID is not set: record <system_identifier>/<database> of the production database independently (select system_identifier from pg_control_system()) and pin it");
  else if (!/^\d+\/[^/\s]+$/.test(want)) out.push(`RELEASE_EXPECTED_DB_ID must look like <system_identifier>/<database> (digits, a slash, the database name), got "${want}"`);
  if (!runtime) out.push(`no readable runtime connection (DATABASE_URL or POSTGRES_URL)${notes.runtimeError ? `: ${notes.runtimeError}` : ""}`);
  if (!migration) out.push(`no readable migration connection (MIGRATE_DATABASE_URL or POSTGRES_URL_NON_POOLING)${notes.migrationError ? `: ${notes.migrationError}` : ""}`);
  for (const [name, id] of [["runtime", runtime], ["migration", migration]] as const) {
    if (id && !id.sid) out.push(`cannot read pg_control_system() as role ${id.role} on the ${name} URL (fail closed): grant that role EXECUTE on pg_control_system() or use a role that can, so the server identity can be proven`);
  }
  if (runtime && migration) {
    out.push(...identityProblems(runtime, migration, want || undefined));
    if (want && /^\d+\/[^/\s]+$/.test(want)) {
      const [sid, db] = want.split("/");
      if (migration.sid && (migration.sid !== sid || migration.db !== db)) out.push(`the migration database (${migration.sid}/${migration.db}) is not the pinned RELEASE_EXPECTED_DB_ID (${want})`);
    }
  }
  return [...new Set(out)];
}

/** The Supabase project ref an endpoint belongs to: `db.<ref>.supabase.co` (direct) or the pooler username `postgres.<ref>`; null when it cannot be read. */
export function projectRefOfUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    const host = /^db\.([a-z0-9]{10,}?)\.supabase\.co$/i.exec(u.hostname);
    if (host) return host[1].toLowerCase();
    // The username form only counts on a recognised Supabase pooler host and a single `role.ref` username; any other host could be a clone that accepts a copied role.
    if (!/^[a-z0-9-]+\.pooler\.supabase\.com$/i.test(u.hostname)) return null;
    const user = /^[a-z_][a-z0-9_-]*\.([a-z0-9]{10,})$/i.exec(decodeURIComponent(u.username));
    return user ? user[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Optional second pin (R32): when RELEASE_EXPECTED_PROJECT_REF is set (a blank value fails; absent skips), BOTH the runtime and the migration URL must belong to that Supabase project.
 * The system identifier alone cannot tell a physical clone or branch from production, so set this pin before using one as a release target.
 */
export function projectRefProblems(runtimeUrl: string | undefined, migrationUrl: string | undefined, expected: string | undefined): string[] {
  if (expected === undefined) return [];
  const want = expected.trim().toLowerCase();
  if (!want) return ["RELEASE_EXPECTED_PROJECT_REF is set but blank: set it to the Supabase project ref, or remove the variable to skip this check"];
  if (!/^[a-z0-9]{10,}$/.test(want)) return [`RELEASE_EXPECTED_PROJECT_REF must be the Supabase project ref (letters and digits), got "${want}"`];
  const out: string[] = [];
  for (const [name, url] of [["runtime", runtimeUrl], ["migration", migrationUrl]] as const) {
    const got = url ? projectRefOfUrl(url) : null;
    if (!got) out.push(`cannot read the project ref from the ${name} URL (use the db.<ref>.supabase.co host, or a *.pooler.supabase.com host with a <role>.<ref> username) to check RELEASE_EXPECTED_PROJECT_REF`);
    else if (got !== want) out.push(`the ${name} URL belongs to project ${got}, not the pinned RELEASE_EXPECTED_PROJECT_REF (${want})`);
  }
  return out;
}
