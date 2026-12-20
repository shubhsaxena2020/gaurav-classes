/** WP-14 migration-ledger and Data-API denial checks. The static checks run everywhere; the Postgres ones need HARNESS_GATE_PG_URL (loopback). */
import { describe, it, expect } from "vitest";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { livePgChecks, staticLedger } from "../../../scripts/harness-gate/ledger-check";

const root = process.cwd();
const failing = (cs: { ok: boolean; name: string }[]) => cs.filter((c) => !c.ok).map((c) => c.name);

function sandbox(): string {
  const dir = mkdtempSync(join(tmpdir(), "gate-ledger-"));
  cpSync(join(root, "drizzle"), join(dir, "drizzle"), { recursive: true });
  mkdirSync(join(dir, "src", "db"), { recursive: true });
  cpSync(join(root, "src", "db", "migrations.generated.ts"), join(dir, "src", "db", "migrations.generated.ts"));
  return dir;
}

/** Journal a harness migration the way integration does: SQL file plus a journal entry at the end. */
function addHarness(dir: string, tag: string, sql: string) {
  const jp = join(dir, "drizzle", "meta", "_journal.json");
  const j = JSON.parse(readFileSync(jp, "utf8")) as { entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[] };
  const last = j.entries[j.entries.length - 1];
  j.entries.push({ idx: last.idx + 1, version: "7", when: last.when + 100, tag, breakpoints: true });
  writeFileSync(jp, JSON.stringify(j));
  writeFileSync(join(dir, "drizzle", `${tag}.sql`), sql);
}

describe("static ledger", () => {
  it("passes on the repository as it is", () => {
    expect(failing(staticLedger(root))).toEqual([]);
  });

  it("catches a journal gap, a stray .sql file, a harness migration that forgot RLS, and a harness SQL file left outside the journal", () => {
    const dir = sandbox();
    try {
      const jp = join(dir, "drizzle", "meta", "_journal.json");
      const j = JSON.parse(readFileSync(jp, "utf8"));
      j.entries[5].idx = 9;
      writeFileSync(jp, JSON.stringify(j));
      writeFileSync(join(dir, "drizzle", "9999_stray.sql"), "select 1;");
      addHarness(dir, "0099_h09_bad", "create table if not exists h09_t (id int);");
      mkdirSync(join(dir, "drizzle", "harness"), { recursive: true });
      writeFileSync(join(dir, "drizzle", "harness", "h09_left.sql"), "select 1;");
      const bad = failing(staticLedger(dir));
      expect(bad).toEqual(expect.arrayContaining(["journal idx is contiguous from 0", "no .sql file outside the journal in drizzle/", "0099_h09_bad.sql: creates tables, so enables RLS, denies and revokes in the same file", "no harness SQL file is left outside the journal in drizzle/harness/"]));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("catches an embedded-module drift and a bare CREATE TABLE", () => {
    const dir = sandbox();
    try {
      const gp = join(dir, "src", "db", "migrations.generated.ts");
      writeFileSync(gp, readFileSync(gp, "utf8").replace(/\{\s*"tag": "0021_r7_single_centre"[\s\S]*$/, "];\n"));
      addHarness(dir, "0029_h09_bare", "create table h09_t (id int); alter table h09_t enable row level security; create policy deny_all on h09_t using (false); revoke all on h09_t from anon;");
      const bad = failing(staticLedger(dir));
      expect(bad).toContain("embedded PGlite migrations match the journal");
      expect(bad).toContain("0029_h09_bare.sql: idempotent forms only");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("live Postgres", () => {
  it("refuses a non-loopback URL before touching anything", async () => {
    await expect(livePgChecks("postgres://u:p@db.example.com:5432/postgres", root)).rejects.toThrow(/loopback/);
  });

  it.skipIf(!process.env.HARNESS_GATE_PG_URL)("applies the journal and every harness file twice, and denies anon and authenticated on tables, sequences and functions", async () => {
    const r = await livePgChecks(process.env.HARNESS_GATE_PG_URL!, root);
    expect(failing(r.checks)).toEqual([]);
    expect(r.harnessTables.length).toBeGreaterThanOrEqual(7);
  }, 120_000);

  // Since r9 (migration 0024) an event trigger turns RLS on for every new public table and the default privileges hand the API roles nothing, so a harness migration
  // that forgets to lock itself down is still contained. The static check ("creates tables, so enables RLS...") is what flags the forgetful file.
  it.skipIf(!process.env.HARNESS_GATE_PG_URL)("a harness migration that forgets to lock itself down is still denied by r9's lockdown", async () => {
    const dir = sandbox();
    try {
      addHarness(dir, "0029_h09_open", "create table if not exists h09_open (id int);");
      const r = await livePgChecks(process.env.HARNESS_GATE_PG_URL!, dir);
      expect(r.harnessTables).toContain("h09_open");
      expect(failing(r.checks)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
