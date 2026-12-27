import { beforeAll, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import type { PGlite } from "@electric-sql/pglite";
import { createTestDb } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { makeScope } from "@/server/scope";
import { loadAuthedUser } from "@/server/auth-core";
import { toolsFor, type ToolCtx } from "@/server/ai/agent/tools";
import "@/server/ai/agent/data";
import { WorkResults } from "@/server/ai/agent/work";

let ctx: ToolCtx;
beforeAll(async () => {
  const db = await createTestDb("multi");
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
  await db.execute(sql`analyze`);
});

const cases: [string, Record<string,unknown>, number][] = [
  ["student", { name: "Aarav Demo Sharma" }, 42],
  ["teacher", { name: "Demo Teacher Maths" }, 45],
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
  const client = (ctx.db as unknown as { $client: PGlite }).$client;
  const spy = vi.spyOn(client, "query");
  const t = toolsFor(ctx.scope.role).find(t => t.name === (args.name ? "person_report" : "query_data"))!;
  const start = performance.now();
  try {
    const r = await t.prepare({ ...ctx, results: new WorkResults() }, t.schema.parse(args));
    const elapsed = Math.round(performance.now() - start);
    console.log(label,elapsed,"ms",spy.mock.calls.length,"SQL");
    expect(r.kind).toBe("answer");
    expect(spy.mock.calls.length).toBeGreaterThan(0);
    expect(spy.mock.calls.length).toBeLessThanOrEqual(max);
  } finally { spy.mockRestore(); }
});
