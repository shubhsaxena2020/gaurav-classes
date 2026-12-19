/**
 * Runs the pending drizzle migrations one at a time, each in its own short transaction, on ONE session with a bounded lock wait and statement time,
 * and under a database-wide advisory lock so two runners can never replay the same pending work (R14, RI-10).
 * Drizzle's own migrator applies every pending file in a single transaction; running it once per journal entry (with the journal cut after that entry)
 * keeps each ALTER TABLE lock to the length of its own migration and gives a clear "stopped at 00NN" when something times out.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import type postgres from "postgres";

export const MIGRATE_DEFAULTS = { lockTimeoutMs: 5_000, statementTimeoutMs: 120_000 } as const;
const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : d);

export type MigrateOptions = { folder?: string; lockTimeoutMs?: number; statementTimeoutMs?: number; log?: (m: string) => void; /** Runs after the last migration while the advisory lock is still held (the final lockdown and its check). */ whileLocked?: () => Promise<void> };

/** The journal cut after entry `i` (inclusive): what a "migrate up to this one" run needs. */
export function journalUpTo(journal: { entries: { idx: number }[] }, i: number) {
  return { ...journal, entries: journal.entries.slice(0, i + 1) };
}

export async function runMigrations(client: postgres.Sql, opts: MigrateOptions = {}): Promise<{ applied: string[] }> {
  const folder = opts.folder ?? "drizzle";
  const log = opts.log ?? (() => undefined);
  const lockMs = opts.lockTimeoutMs ?? num(process.env.MIGRATE_LOCK_TIMEOUT_MS, MIGRATE_DEFAULTS.lockTimeoutMs);
  const stmtMs = opts.statementTimeoutMs ?? num(process.env.MIGRATE_STATEMENT_TIMEOUT_MS, MIGRATE_DEFAULTS.statementTimeoutMs);
  // The client must be a single session (max: 1): SET and the advisory lock live on that connection.
  await client.unsafe(`set lock_timeout = ${lockMs}; set statement_timeout = ${stmtMs}`);
  const [{ got }] = (await client.unsafe(`select pg_try_advisory_lock(hashtext('gc-migrate')) as got`)) as unknown as { got: boolean }[];
  if (!got) throw new Error("Another migration run holds the migration lock. Wait for it to finish; do not start a second runner.");
  const journalPath = join(folder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { idx: number; tag: string }[] };
  const before = await ledgerCount(client);
  const applied: string[] = [];
  const db = drizzle(client);
  try {
    for (let i = 0; i < journal.entries.length; i++) {
      const tmp = mkdtempSync(join(tmpdir(), "gc-mig-"));
      try {
        cpSync(folder, tmp, { recursive: true });
        writeFileSync(join(tmp, "meta", "_journal.json"), JSON.stringify(journalUpTo(journal, i)));
        const n0 = await ledgerCount(client);
        try {
          await migrate(db, { migrationsFolder: tmp });
        } catch (e) {
          throw new Error(`Migration ${journal.entries[i].tag} failed and was rolled back (lock wait ${lockMs} ms, statement ${stmtMs} ms): ${(e as Error).message}. Earlier migrations stay applied; fix the cause and run again.`);
        }
        if ((await ledgerCount(client)) > n0) {
          applied.push(journal.entries[i].tag);
          log(`applied ${journal.entries[i].tag}`);
        }
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
    await opts.whileLocked?.();
  } finally {
    await client.unsafe(`select pg_advisory_unlock(hashtext('gc-migrate'))`).catch(() => undefined);
  }
  log(`ledger ${before} -> ${await ledgerCount(client)}`);
  return { applied };
}

async function ledgerCount(client: postgres.Sql): Promise<number> {
  try {
    return Number(((await client.unsafe(`select count(*)::int as n from drizzle.__drizzle_migrations`)) as unknown as { n: number }[])[0].n);
  } catch {
    return 0; // the ledger does not exist yet
  }
}
