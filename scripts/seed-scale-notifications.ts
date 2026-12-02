/**
 * LOCAL-ONLY seed on top of scripts/seed-scale.ts for the notification centre: logins for 40% of the students, a parent login for 70% of them
 * (every 20th parent is linked to a second child, a brother or sister), and generated classes for the next 14 days so there is something to cancel.
 *
 *   SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55434/gc_scale npx tsx scripts/seed-scale-notifications.ts
 *
 * Refuses to run against anything but localhost: it must never touch the live database.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { ensureOccurrences } from "../src/server/occurrences";
import { addDays, todayIST } from "../src/lib/money";

const url = process.env.SCALE_PG_URL;
if (!url) throw new Error("Set SCALE_PG_URL to a LOCAL Postgres (never the live database).");
const host = new URL(url).hostname;
if (!["localhost", "127.0.0.1", "::1"].includes(host)) throw new Error(`Refusing to seed bulk data on non-local host ${host}.`);

async function main() {
  const sql = postgres(url!, { max: 1, max_pipeline: 1, prepare: false, onnotice: () => {} });
  const db = drizzle(sql, { schema }) as unknown as DB;
  const [{ n }] = await sql`select count(*)::int as n from students where name like '% %' and phone like '9%'`;
  if (n < 1000) throw new Error("Run scripts/seed-scale.ts first.");
  const t0 = Date.now();
  // Student logins: phone = the student's own phone (the sign-in rule), 40% of students.
  await sql`
    insert into users (id, role, name, phone, password_hash)
    select ('00000000-0000-4000-8000-' || lpad((300000 + row_number() over (order by s.id))::text, 12, '0'))::uuid, 'student', s.name, s.phone, 'x'
    from students s where s.user_id is null and s.id::text like '00000000-0000-4000-8000-0000001%' and (abs(hashtext(s.id::text)) % 5) < 2
    on conflict do nothing`;
  await sql`
    update students s set user_id = u.id from users u where u.role = 'student' and u.phone = s.phone and s.user_id is null`;
  // Parent logins: one per student for 70% of students (phone = guardian phone), linked to that student.
  await sql`
    insert into users (id, role, name, phone, password_hash)
    select ('00000000-0000-4000-8000-' || lpad((600000 + row_number() over (order by s.id))::text, 12, '0'))::uuid, 'parent', s.guardian_name, s.guardian_phone, 'x'
    from students s where s.guardian_phone <> '' and (abs(hashtext(s.id::text || 'p')) % 10) < 7 and s.id::text like '00000000-0000-4000-8000-0000001%'
    on conflict do nothing`;
  await sql`
    insert into parent_links (parent_user_id, student_id, branch_id)
    select u.id, s.id, s.branch_id from students s join users u on u.role = 'parent' and u.phone = s.guardian_phone
    on conflict do nothing`;
  // Every 20th parent also has a second child in the same branch (ids three apart, because the seed deals branches round-robin).
  await sql`
    insert into parent_links (parent_user_id, student_id, branch_id)
    select pl.parent_user_id, s2.id, s2.branch_id
    from parent_links pl join students s on s.id = pl.student_id
    join students s2 on s2.id = ('00000000-0000-4000-8000-' || lpad((substr(s.id::text, 25)::bigint + 3)::text, 12, '0'))::uuid
    where (abs(hashtext(pl.parent_user_id::text)) % 20) = 0 and s2.branch_id = s.branch_id
    on conflict do nothing`;
  const today = todayIST();
  await ensureOccurrences(db, { from: today, to: addDays(today, 14) });
  await sql`analyze`;
  const [c] = await sql`select (select count(*) from users where role = 'student')::int student_logins, (select count(*) from users where role = 'parent')::int parent_logins, (select count(*) from parent_links)::int parent_links, (select count(*) from timetable_occurrences)::int occurrences`;
  console.log(JSON.stringify(c), `${Date.now() - t0} ms`);
  await sql.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
