import postgres from "postgres";
import { preflightProblems, projectRefProblems, type DbIdentity } from "./release-check";
import { appDbUrl, strictMigrateUrl } from "./url";

type Row = Record<string, unknown>;

export async function identify(c: postgres.Sql): Promise<DbIdentity> {
  const [base] = (await c.unsafe(`select current_database()::text db, current_user::text role, coalesce(inet_server_addr()::text, '') addr, coalesce(inet_server_port()::text, '') port`)) as unknown as Row[];
  const sid = (await c.unsafe(`select system_identifier::text sid from pg_control_system()`).catch(() => null)) as unknown as Row[] | null;
  return { db: String(base.db), role: String(base.role), addr: String(base.addr), port: String(base.port), sid: sid?.[0]?.sid ? String(sid[0].sid) : null };
}

async function identityOf(url: string | undefined): Promise<{ id: DbIdentity | null; error?: string }> {
  if (!url) return { id: null, error: "no URL configured" };
  const c = postgres(url, { max: 1, prepare: false, onnotice: () => {}, connect_timeout: 15 });
  try {
    return { id: await identify(c) };
  } catch (e) {
    return { id: null, error: (e as Error).message };
  } finally {
    await c.end({ timeout: 5 }).catch(() => {});
  }
}

/** Read-only: runs two SELECTs per URL and nothing else. Returns the problems (empty = safe to migrate). */
export async function runPreflight(env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const picked = strictMigrateUrl(env);
  const migUrl = "url" in picked ? picked.url : undefined;
  const extra = "error" in picked ? [`migration URL: ${picked.error}`] : [];
  // The pin is decided from the URLs alone, so a wrong or unreadable project is reported before any connection (and its timeout) is spent on it.
  const refProblems = projectRefProblems(appDbUrl(env), migUrl, env.RELEASE_EXPECTED_PROJECT_REF);
  if (refProblems.length) return [...extra, ...refProblems];
  const rt = await identityOf(appDbUrl(env));
  const mg = migUrl ? await identityOf(migUrl) : { id: null as DbIdentity | null, error: "no usable migration URL" };
  return [...extra, ...preflightProblems(rt.id, mg.id, env.RELEASE_EXPECTED_DB_ID, { runtimeError: rt.error, migrationError: mg.error })];
}
