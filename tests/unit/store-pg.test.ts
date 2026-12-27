import { expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/db/schema";
import { migrations } from "@/db/migrations.generated";
import { makeScope } from "@/server/scope";
import { issueBill } from "@/server/store-bills";
import { single } from "@/lib/store";

const url = process.env.TEST_PG_URL;
it.skipIf(!url)("numbers remain gapless under concurrent Postgres transactions", async () => {
  const name = "gc_store_" + Date.now();
  const admin = postgres(url!, { max: 1, onnotice: () => {} });
  const u = new URL(url!);
  u.pathname = "/" + name;
  const client = postgres(u.toString(), { max: 6, prepare: false, onnotice: () => {} });
  try {
    await admin.unsafe("create database " + name);
    for (const m of migrations) for (const stmt of m.statements) await client.unsafe(stmt);
    const db = drizzle(client, { schema });
    const [branch] = await db.insert(schema.branches).values({ name: "Test", code: "T" }).returning();
    const [user] = await db.insert(schema.users).values({ role: "branch_admin", name: "Test", phone: "9000000001", passwordHash: "!" }).returning();
    const scope = makeScope({ ...user, branchIds: [branch.id] });
    const rows = await Promise.all(Array.from({ length: 24 }, () => issueBill(db, scope, {
      token: crypto.randomUUID(), name: "Test", phone: "", studentId: null, lines: [single("Book", 100)], mode: "cash", paid: 100, round: false,
    })));
    expect(rows.map((b) => Number(b.number.split("/").pop())).sort((a,b) => a-b)).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
  } finally {
    await client.end({ timeout: 3 });
    await admin.unsafe("drop database if exists " + name);
    await admin.end({ timeout: 3 });
  }
});
