import { beforeAll, expect, it, afterAll } from "vitest";
import { sql } from "drizzle-orm";
import type { PGlite } from "@electric-sql/pglite";
import { createTestDb } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { makeScope } from "@/server/scope";
import { loadAuthedUser } from "@/server/auth-core";
import { toolsFor, type ToolCtx } from "@/server/ai/agent/tools";
import { datasetsFor } from "@/server/ai/agent/data";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/db/schema";
import { setSwitch } from "@/server/ai/service";
import { confirmPending, createPending } from "@/server/ai/agent/pending";
import { execRows } from "@/server/attendance";
import { WorkResults } from "@/server/ai/agent/work";

let ctx: ToolCtx, queries = 0;
const measurements: { task: string; ms: number; sql: number; target: number }[] = [];
async function measure<T>(task:string, target:number, max:number, run:()=>Promise<T>) {
  queries = 0;
  const start = performance.now();
  const result = await run();
  measurements.push({ task, ms:Math.round(performance.now()-start), sql:queries, target });
  expect(queries,task).toBeGreaterThan(0);
  expect(queries,task).toBeLessThanOrEqual(max);
  return result;
}
afterAll(() => console.table(measurements));
beforeAll(async () => {
  const original = await createTestDb("multi");
  const client = (original as unknown as { $client: PGlite }).$client;
  const db = drizzle(client,{schema,logger:{logQuery(){ queries++; }}}) as unknown as ToolCtx["db"];
  ctx = { db, now: new Date(), ip: "", scope: makeScope((await loadAuthedUser(db,ids.owner))!) };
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
});

const cases: [string, Record<string,unknown>, number][] = [
  ["student", { name: "Aarav Demo Sharma" }, 36],
  ["teacher", { name: "Demo Teacher Maths" }, 34],
  ["staff", { name: ids.adminGeeta, kind:"staff" }, 24],
  ["parent", { name: ids.parent, kind:"parent" }, 24],
  ["test_results", { dataset: "test_results", filters: [{ column: "student", op: "is", value: "Aarav" }] }, 8],
  ["attendance", { dataset: "attendance", group_by: [{ column: "date",period: "month" }], measures: [{fn:"sum",column:"absent"}] }, 8],
  ["fees", { dataset: "fees", group_by: ["batch"], measures: [{fn:"sum",column:"balance"}] }, 10],
  ["unseen", { dataset:"unseen" }, 4],
];
it("keeps every group in the reference and sends at most sixty to the model", async () => {
  const t = toolsFor(ctx.scope.role).find(t => t.name === "query_data")!;
  const results = new WorkResults();
  const r = await t.prepare({ ...ctx, results }, { dataset: "students", group_by: ["student_id"] });
  if (r.kind !== "answer") throw Error();
  const m = r.model as { group_count: number; groups: unknown[] };
  expect(m.group_count).toBe(results.all()[0].rows.length);
  expect(m.groups).toHaveLength(60);
});
it.each(cases)("measures %s on 400 students, 40 tests and a year of sheets", async (label, args, max) => {
  const t = toolsFor(ctx.scope.role).find(t => t.name === (args.name ? "person_report" : "query_data"))!;
  const result = await measure((args.name ? "report " : "filtered/grouped ") + label, args.name ? 1500 : 700, max,
    () => t.prepare({ ...ctx, results: new WorkResults() }, t.schema.parse(args)));
  expect(result.kind).toBe("answer");
});
for (const role of ["super_admin","student"] as const) {
  it.each(datasetsFor(role).map(d=>[d.name]))(role + " dataset %s",async dataset => {
    const scope = role === "student" ? makeScope((await loadAuthedUser(ctx.db,ids.student))!) : ctx.scope;
    const t = toolsFor(scope.role).find(t=>t.name==="query_data")!;
    const result = await measure(role + " " + dataset,700,role === "student" ? 12 : dataset === "teacher_work" ? 15 : dataset === "orders" ? 12 : 6,
      () => t.prepare({...ctx,scope,results:new WorkResults()},t.schema.parse({dataset})));
    expect(result.kind).toBe("answer");
  },60000);
}
it.each([1,50])("measures preview and confirm for %i edits",async n => {
  const t = toolsFor(ctx.scope.role).find(t=>t.name==="do_action")!;
  const rows = execRows<{id:string}>(await ctx.db.execute(sql`select id from students where name like 'Scale Student %' order by id limit ${n}`));
  const values = rows.map(r=>({student:r.id,changes:{school:"Demo "+n}}));
  const target = n===1?700:1500;
  const pending = await measure("preview "+n,target,7,async () => {
    const p = await t.prepare({...ctx,userText:"Correct the schools"},t.schema.parse({action:"edit_student",values}));
    if (p.kind!=="preview") throw Error(JSON.stringify(p));
    expect(p.preview.lines).toHaveLength(n);
    return createPending(ctx.db,ctx.scope,t.name,p.payload,p.preview);
  });
  const confirmed = await measure("confirm "+n,target,25+5*n,()=>confirmPending(ctx.db,ctx.scope,pending.actionId));
  expect(confirmed.ok,JSON.stringify(confirmed)).toBe(true);
  expect(execRows(await ctx.db.execute(sql`select id from students where school=${"Demo "+n}`))).toHaveLength(n);
},60000);
