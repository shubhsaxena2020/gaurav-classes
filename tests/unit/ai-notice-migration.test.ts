import { expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb } from "@/db";
import { migrations } from "@/db/migrations.generated";
import { boards, storedPages } from "@/server/ai/agent/web-notices";
import journal from "../../drizzle/meta/_journal.json";

it("migrates the empty public cache in order and locks down pre-existing copies too", async () => {
  expect(migrations.map(m => m.tag)).toEqual(journal.entries.map(e => e.tag));
  for (const [i, entry] of journal.entries.entries()) {
    expect(Number(entry.tag.slice(0, 4))).toBe(entry.idx);
    if (i) expect(entry.when).toBeGreaterThan(journal.entries[i - 1].when);
  }
  const db = await createTestDb("multi");
  expect(await storedPages(db, boards[0], () => {})).toEqual([]);
  const query = async (q: string) => (await db.execute(sql.raw(q)) as unknown as { rows: unknown[] }).rows;
  const locked = "select relrowsecurity from pg_class where oid='public.ai_public_notices'::regclass";
  expect(await query(locked)).toEqual([{ relrowsecurity: true }]);
  await query("CREATE ROLE anon");
  await query("CREATE ROLE authenticated");
  await query("GRANT ALL ON ai_public_notices TO PUBLIC, anon, authenticated");
  await query("ALTER TABLE ai_public_notices DISABLE ROW LEVEL SECURITY");
  await query("INSERT INTO ai_public_notices VALUES ('https://ssc.gov.in/example','SSC','Sample','Body',1)");
  for (const stmt of migrations.find(m => m.tag === "0038_ai_public_notices")!.statements) await query(stmt);
  expect(await query(locked)).toEqual([{ relrowsecurity: true }]);
  expect(await query("select title from ai_public_notices")).toEqual([{ title: "Sample" }]);
  expect(await query("select grantee from information_schema.table_privileges where table_name='ai_public_notices' and grantee in ('anon','authenticated','PUBLIC')")).toEqual([]);
});
