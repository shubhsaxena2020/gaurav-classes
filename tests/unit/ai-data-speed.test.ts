import { measureGaps } from "./ai-measure";
import { beforeAll, expect, it, afterAll } from "vitest";
import { sql } from "drizzle-orm";
import { DEMO_IDS as ids } from "@/db/seed";
import { makeScope } from "@/server/scope";
import { loadAuthedUser } from "@/server/auth-core";
import { toolsFor, type ToolCtx } from "@/server/ai/agent/tools";
import { datasetsFor } from "@/server/ai/agent/data";
import { confirmPending, createPending } from "@/server/ai/agent/pending";
import { execRows } from "@/server/attendance";
import { WorkResults } from "@/server/ai/agent/work";

import { scaleDatabase } from "./ai-scale";
import { addDays, todayIST } from "@/lib/money";

let gaps: ReturnType<typeof measureGaps>;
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
afterAll(() => { const timing = gaps?.stop(); console.table(measurements.map(m => ({ ...m, ...timing }))); });
beforeAll(async () => {
  ctx = await scaleDatabase(()=>{ queries++; });
  gaps = measureGaps();
});

const cases: [string, Record<string,unknown>, number][] = [
  ["student", { name: "Aarav Demo Sharma" }, 36],
  ["teacher", { name: "Demo Teacher Maths" }, 34],
  ["staff", { name: ids.adminGeeta, kind:"staff" }, 24],
  ["parent", { name: ids.parent, kind:"parent" }, 24],
  ["test_results", { dataset: "test_results", filters: [{ column: "student", op: "is", value: "Aarav" }] }, 8],
  ["attendance", { dataset: "attendance", from:addDays(todayIST(),-364), group_by: [{ column: "date",period: "month" }], measures: [{fn:"sum",column:"absent"}] }, 8],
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
it.each(["attendance","test_results","topics"])("summarises a year of %s in the database",async dataset=>{
  const t = toolsFor(ctx.scope.role).find(t=>t.name==="query_data")!;
  const results = new WorkResults();
  const args={dataset,from:addDays(todayIST(),-364),to:todayIST()};
  await measure("year "+dataset,700,7,()=>t.prepare({...ctx,results},t.schema.parse(args)));
  expect(results.all()[0].rows.length).toBeLessThan(500);
},60000);
for (const role of ["super_admin","student"] as const) {
  it.each(datasetsFor(role).map(d=>[d.name]))(role + " dataset %s",async dataset => {
    const scope = role === "student" ? makeScope((await loadAuthedUser(ctx.db,ids.student))!) : ctx.scope;
    const t = toolsFor(scope.role).find(t=>t.name==="query_data")!;
    const result = await measure(role + " " + dataset,700,role === "student" ? 12 : dataset === "teacher_work" ? 15 : dataset === "orders" ? 12 : 6,
      () => t.prepare({...ctx,scope,results:new WorkResults()},t.schema.parse({dataset})));
    expect(result.kind).toBe("answer");
    // Reading the transactions should not fetch the fee plan or each enrolment ledger.
    if(role==="student" && dataset==="payments") expect(queries).toBeLessThanOrEqual(8);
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
  const confirmed = await measure("confirm "+n,target,25,()=>confirmPending(ctx.db,ctx.scope,pending.actionId));
  expect(confirmed.ok,JSON.stringify(confirmed)).toBe(true);
  expect(execRows(await ctx.db.execute(sql`select entity_id from audit_log where action='student.update' and details->>'via'='ai_assistant'
    and entity_id in (select id::text from students where school=${"Demo "+n}) group by entity_id having count(*)>=1`))).toHaveLength(n);
  expect(execRows(await ctx.db.execute(sql`select id from students where school=${"Demo "+n}`))).toHaveLength(n);
},60000);
