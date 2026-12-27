import { sql } from "drizzle-orm";
import type { PGlite } from "@electric-sql/pglite";
import { createTestDb } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { makeScope } from "@/server/scope";
import { loadAuthedUser } from "@/server/auth-core";
import { type ToolCtx } from "@/server/ai/agent/tools";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/db/schema";
import { setSwitch } from "@/server/ai/service";

export async function scaleDatabase(logQuery:(sql:string)=>void) {
  const original = await createTestDb("multi");
  const client = (original as unknown as { $client: PGlite }).$client;
  const db = drizzle(client,{schema,logger:{logQuery}}) as unknown as ToolCtx["db"];
  const ctx = { db, now: new Date(), ip: "", scope: makeScope((await loadAuthedUser(db,ids.owner))!) };
  const branch = ids.geeta, batch = ids.batchGnMaths10;
  await db.execute(sql`insert into students(branch_id,name,phone)
    select ${branch},'Scale Student '||n,'8'||lpad(n::text,9,'0') from generate_series(1,400-(select count(*)::int from students)) n`);
  await db.execute(sql`insert into enrolments(student_id,batch_id,branch_id,joined_on)
    select id,${batch},${branch},current_date-366 from students where name like 'Scale Student %'`);
  await db.execute(sql`insert into attendance_sheets(branch_id,batch_id,sheet_date,roster_size)
    select ${branch},${batch},current_date-n,380 from generate_series(1,365) n on conflict do nothing`);
  await db.execute(sql`insert into tests(branch_id,batch_id,title,status,starts_at,ends_at,duration_min,created_by)
    select ${branch},${batch},'Scale test '||n,'published',now()-interval '2 days',now()-interval '1 day',60,${ids.teacherMath}
    from generate_series(1,40-(select count(*)::int from tests)) n`);
  await db.execute(sql`insert into attempts(test_id,student_id,batch_id,branch_id,started_at,deadline_at,submitted_at,score_hundredths)
    select t.id,e.student_id,t.batch_id,t.branch_id,t.starts_at,t.ends_at,t.ends_at,100 from tests t join enrolments e on t.batch_id=e.batch_id
    where t.title like 'Scale test %'`);
  await setSwitch(db,ctx.scope,branch,"assistant",true);
  await db.execute(sql`analyze`);
  return ctx;
}
