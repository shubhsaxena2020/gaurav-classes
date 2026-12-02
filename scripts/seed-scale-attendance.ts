/**
 * LOCAL-ONLY attendance seed on top of scripts/seed-scale.ts: sheets for the last 4 weeks of every scale batch's classes (attached to the generated
 * occurrences), about 9% of the roster as exceptions (absent, late, leave, medical), and the monthly summary for every batch and month.
 *
 *   SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55433/gc_scale npx tsx scripts/seed-scale-attendance.ts
 *
 * Refuses to run against anything but localhost.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { ensureOccurrences } from "../src/server/occurrences";
import { rebuildMonthly } from "../src/server/attendance";
import { addDays, todayIST } from "../src/lib/money";

const url = process.env.SCALE_PG_URL;
if (!url) throw new Error("Set SCALE_PG_URL to a LOCAL Postgres (never the live database).");
const host = new URL(url).hostname;
if (!["localhost", "127.0.0.1", "::1"].includes(host)) throw new Error(`Refusing to seed bulk data on non-local host ${host}.`);

async function main() {
  const sql = postgres(url!, { max: 1, max_pipeline: 1, prepare: false, onnotice: () => {} });
  const db = drizzle(sql, { schema }) as unknown as DB;
  const today = todayIST();
  const from = addDays(today, -28);
  const t0 = Date.now();
  await ensureOccurrences(db, { from, to: today });
  await sql`
    insert into attendance_sheets (occurrence_id, branch_id, batch_id, sheet_date, counts, roster_size, marked_by_name)
    select o.id, o.branch_id, o.batch_id, o.date, true,
           (select count(*)::int from enrolments e where e.batch_id = o.batch_id and e.status = 'active' and e.joined_on <= o.date), 'Scale Seed'
    from timetable_occurrences o join batches b on b.id = o.batch_id
    where o.date between ${from}::date and ${today}::date and o.status = 'scheduled' and b.name like 'Scale Batch%'
      and (o.date < ${today}::date or (abs(hashtext(o.id::text)) % 2) = 0)
    on conflict do nothing`;
  await sql`update timetable_occurrences set status = 'completed' where status = 'scheduled' and id in (select occurrence_id from attendance_sheets where occurrence_id is not null)`;
  await sql`
    insert into attendance_exceptions (sheet_id, student_id, code)
    select sh.id, e.student_id, (case when hh.h < 10 then 'absent' when hh.h < 14 then 'late' when hh.h < 16 then 'leave' else 'medical' end)::attendance_code
    from attendance_sheets sh
    join enrolments e on e.batch_id = sh.batch_id and e.status = 'active' and e.joined_on <= sh.sheet_date
    cross join lateral (select abs(hashtext(sh.id::text || e.student_id::text)) % 200 as h) hh
    where sh.marked_by_name = 'Scale Seed' and hh.h < 18
    on conflict do nothing`;
  const pairs = await sql`select distinct batch_id, to_char(sheet_date, 'YYYY-MM') as month from attendance_sheets`;
  for (const p of pairs) await rebuildMonthly(db, p.batch_id as string, p.month as string);
  await sql`analyze`;
  const [c] = await sql`select (select count(*) from attendance_sheets)::int sheets, (select count(*) from attendance_exceptions)::int exceptions, (select count(*) from attendance_monthly)::int monthly, (select sum(roster_size) from attendance_sheets)::int roster_slots`;
  console.log(JSON.stringify(c), `${Date.now() - t0} ms`);
  await sql.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
