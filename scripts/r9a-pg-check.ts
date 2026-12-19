/**
 * R9a migration check against a real Postgres (throwaway docker container), never production:
 *   R9A_CHECK_URL=postgres://postgres:x@127.0.0.1:55431/postgres npx tsx scripts/r9a-pg-check.ts
 * Migrates to 0021, inserts a chat row, applies 0022 (adds ai_chat_messages.tainted), checks the row survived with tainted=false, then runs the 0022 SQL again (idempotent).
 */
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

const url = process.env.R9A_CHECK_URL;
if (!url || !/127\.0\.0\.1|localhost/.test(url)) throw new Error("R9A_CHECK_URL must point at a local throwaway Postgres");
const ok = (c: boolean, m: string) => {
  console.log(`${c ? "PASS" : "FAIL"} ${m}`);
  if (!c) process.exitCode = 1;
};
async function main() {
  const client = postgres(url!, { max: 1, onnotice: () => {}, prepare: false });
  await client.unsafe("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public; create extension if not exists pg_trgm;");
  const tmp = mkdtempSync(join(tmpdir(), "r9a-mig-"));
  cpSync("drizzle", tmp, { recursive: true });
  const jp = join(tmp, "meta", "_journal.json");
  const j = JSON.parse(readFileSync(jp, "utf8"));
  j.entries = j.entries.filter((e: { tag: string }) => !e.tag.startsWith("0022_"));
  writeFileSync(jp, JSON.stringify(j));
  await migrate(drizzle(client), { migrationsFolder: tmp });
  rmSync(tmp, { recursive: true, force: true });
  await client.unsafe("insert into ai_chat_messages (user_id, role, content) values (gen_random_uuid(), 'assistant', 'before')");
  await migrate(drizzle(client), { migrationsFolder: "drizzle" });
  const r = await client.unsafe("select content, tainted from ai_chat_messages");
  ok(r.length === 1 && r[0].content === "before" && r[0].tainted === false, "existing row kept, tainted defaults to false");
  await client.unsafe(readFileSync("drizzle/0022_r9a_ai_chat_tainted.sql", "utf8"));
  ok((await client.unsafe("select count(*)::int n from ai_chat_messages"))[0].n === 1, "0022 SQL is idempotent (second run changed nothing)");
  const mig = await client.unsafe("select count(*)::int n from drizzle.__drizzle_migrations");
  console.log("migrations applied:", mig[0].n);
  await client.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
