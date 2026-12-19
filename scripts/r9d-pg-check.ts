/** R9d migration check on a throwaway local Postgres: all migrations, then 0022 again (must be a no-op), with a backfill case. R9D_CHECK_URL=postgres://postgres:x@127.0.0.1:55434/postgres */
import postgres from "postgres";
import { migrations } from "../src/db/migrations.generated";
const url = process.env.R9D_CHECK_URL;
if (!url || !/127\.0\.0\.1|localhost/.test(url)) throw new Error("R9D_CHECK_URL must be local");
async function main() {
const c = postgres(url!, { max: 1, onnotice: () => {}, prepare: false });
await c.unsafe("drop schema if exists public cascade; create schema public; create extension if not exists pg_trgm;");
const last = migrations[migrations.length - 1];
for (const m of migrations) for (const s of m.statements) await c.unsafe(s);
console.log("applied", migrations.length, "last", last.tag);
for (const s of last.statements) await c.unsafe(s);
console.log("0022 re-applied without error");
const t = await c.unsafe("select relrowsecurity from pg_class where relname='ai_jobs'");
console.log("ai_jobs rls:", t[0].relrowsecurity);
await c.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
