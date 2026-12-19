import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { dbMode, getDb } from "@/db";
import { migrations } from "@/db/migrations.generated";

export const dynamic = "force-dynamic";

/**
 * More than "the database answers": the tables this release added must be readable by the role the app uses, and (on real Postgres) the migration
 * ledger must hold at least as many migrations as this build embeds. A database that was not migrated, or the wrong one, fails here, not on the first login (R14, RI-02).
 */
export async function GET() {
  try {
    const db = await getDb();
    await db.execute(sql`select 1`);
    await db.execute(sql`select count(*) from (select 1 from auth_throttle limit 1) a, (select 1 from ai_user_state limit 1) b, (select 1 from ai_jobs limit 1) c`);
    if (dbMode() === "postgres") {
      const rows = (await db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`)) as unknown as { n: number }[];
      if (Number(rows[0]?.n ?? 0) < migrations.length) return NextResponse.json({ ok: false }, { status: 503 });
    }
    return NextResponse.json({ ok: true, db: dbMode() });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
