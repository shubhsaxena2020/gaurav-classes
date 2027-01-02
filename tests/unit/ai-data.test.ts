import { beforeAll, expect, it } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { addDays, todayIST } from "@/lib/money";
import { timetableOccurrences, attendanceSheets, attendanceExceptions } from "@/db/schema";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { execRows } from "@/server/attendance";
import { toolsFor, toolDefs, type ToolCtx } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";
import { datasetsFor } from "@/server/ai/agent/data";
import { updatePreference } from "@/server/ai/agent/preferences";
import { attendance } from "@/server/ai/agent/datasets/learning";
import { insightLines } from "@/server/ai/agent/insights";
import { viewer } from "@/server/ai/agent/datasets/family";
import { refreshReport } from "@/server/ai/agent/reports";
import { Boundary, outbound, rosterNames } from "@/server/ai/boundary";

let db: DB, owner: ToolCtx;
async function context(id: string): Promise<ToolCtx> {
  return { db, scope: makeScope((await loadAuthedUser(db, id))!), ip: "", now: new Date(), results: new WorkResults() };
}
beforeAll(async () => {
  db = await createTestDb("multi");
  // The legacy multi-branch fixture links this child but omits the parent's branch membership.
  await db.execute(sql`insert into user_branches(user_id,branch_id) values (${ids.parent}, ${ids.geeta}) on conflict do nothing`);
  owner = await context(ids.owner);
});
async function run(ctx: ToolCtx, name: string, args: unknown) {
  const t = toolsFor(ctx.scope.role).find(t => t.name === name)!;
  return t.prepare(ctx, t.schema.parse(args));
}
async function read(ctx: ToolCtx, dataset: string, opts: object = {}) {
  const r = await run(ctx, "query_data", { dataset, ...opts });
  if (r.kind !== "answer") throw Error(JSON.stringify(r));
  return ctx.results!.get((r.model as { ref: string }).ref)!;
}
async function number(q: SQL) {
  return Number(execRows<{ n: string }>(await db.execute(q))[0].n);
}
it("preserves a complete month of dates even with an incidental top limit", async () => {
  const results = new WorkResults();
  const dates = Array.from({ length: 31 }, (_, i) => "2026-03-" + String(i + 1).padStart(2, "0"));
  const row = results.add({ title: "Daily", basis: "March", asOf: "", source: { tool: "query_data", args: {} },
    columns: [{ key: "date", label: "Date", type: "date" }, { key: "net", label: "Net", type: "rupees" }],
    rows: dates.map((date, i) => ({ date, net: i })).reverse() });
  const result = await run({ ...owner, results }, "make_chart", { ref: row.ref, kind: "bar", label: "date", values: ["net"], top: 7 });
  expect(result).toMatchObject({ card: { kind: "line", labels: dates } });
});

it("separates assignment instructions, family feedback and personal uploads", async () => {
  const student = await context(ids.student), parent = await context(ids.parent);
  const child = await viewer(parent);
  expect(child.studentId).toBe((await viewer(student)).studentId);
  await db.execute(sql`insert into homework(branch_id,batch_id,title,details,due_on,created_by,created_at) values
    (${child.branchId},${child.batchIds[0]},'Six sums','Solve at 4 pm',current_date,${ids.teacherMath},'2026-12-01 19:00Z'),
    (${child.branchId},${child.batchIds[0]},'Blank task',' ',current_date,${ids.teacherMath},now())`);
  await db.execute(sql`insert into teacher_remarks(branch_id,student_id,teacher_id,body)
    select ${child.branchId},${child.studentId},${ids.teacherMath},'Feedback '||i from generate_series(1,55) i`);
  for (const ctx of [student,parent]) {
    const rows = (await read(ctx,"homework")).rows;
    expect(rows).toContainEqual(expect.objectContaining({title:"Six sums",instructions:"Solve at 4 pm",assigned_at_ist:"2026-12-02 00:30"}));
    expect(rows).toContainEqual(expect.objectContaining({title:"Blank task",instructions:"No instructions were written."}));
    expect(JSON.stringify(rows)).not.toContain("Feedback ");
  }
  const teacher=await context(ids.teacherMath);
  for(const dataset of ["homework","submissions"]) {
    const rows=(await read(teacher,dataset)).rows;
    expect(rows).toContainEqual(expect.objectContaining({homework:"Six sums",instructions:"Solve at 4 pm",assigned_at_ist:"2026-12-02 00:30"}));
  }
  expect((await read(parent,"teacher_feedback")).rows.filter(r=>String(r.comment).startsWith("Feedback "))).toHaveLength(55);
  expect(await run(student,"query_data",{dataset:"teacher_feedback"})).toMatchObject({kind:"error"});
  expect(await run(parent,"query_data",{dataset:"private_notes"})).toMatchObject({kind:"error"});
  expect(datasetsFor("student").map(d=>d.name)).toContain("private_notes");
});
it("keeps an exact two-batch comparison from widening to another Foundation course",async()=>{
  const {query}=await import("@/server/ai/agent/datasets/query");
  const ds=datasetsFor("super_admin").find(d=>d.name==="batches")!;
  const batches=["Bank PO Morning","NDA Foundation","UP Police Foundation"].map((batch,i)=>({batch,enrolled:i?18:21,status:"active"}));
  const result=await query(owner,{...ds,load:async()=>batches},{dataset:"batches",filters:[
    {column:"status",op:"is",value:"active"},{column:"batch",op:"in",value:["Bank PO Morning","NDA Foundation"]}]});
  expect(result.model).toMatchObject({row_count:2,totals:{enrolled:39}});
});
it("keeps every small batch group visible even when the model supplied a top limit", async () => {
  const row = await read(owner, "payments", { group_by: ["batch"], measures: [{ column: "net", fn: "sum" }] });
  expect(row.rows.length).toBeLessThanOrEqual(8);
  const result = await run(owner, "make_chart", { ref: row.ref, kind: "bar", label: "batch", values: ["sum_net"], top: 1 });
  if (result.kind !== "answer" || result.card?.type !== "chart") throw Error("No chart");
  expect(result.card.labels).toEqual(row.rows.map(r => r.batch));
});

it("retains all records, limits only the sample and refreshes with current access", async () => {
  const r = await run(owner, "query_data", { dataset: "fees", limit: 1 });
  expect(r).toMatchObject({ kind: "answer", model: { row_count: await number(sql`select count(*) n from enrolments where status='active'`), sample: [expect.anything()] } });
  const source = owner.results!.all().at(-1)!.source;
  expect((await refreshReport(owner, source)).type).toBe("report");
  await expect(refreshReport(await context(ids.teacherMath), source)).rejects.toThrow();
});
it("offers only permitted datasets and hides legacy tools", async () => {
  expect(toolDefs(toolsFor("teacher")).find(t => t.function.name === "query_data")!.function.description).not.toContain("fees");
  expect(toolsFor("super_admin").some(t => t.name === "top_dues")).toBe(false);
  for (const d of datasetsFor("super_admin")) {
    const r = await read(owner, d.name);
    for (const row of r.rows) expect(Object.values(row), d.name).not.toContain(undefined);
  }
});
it("keeps text untrusted, avoids incidental tables and never sums percentages", async () => {
  const args = { dataset: "attendance", measures: [{ fn: "avg", column: "percent" }] };
  const result = await run(owner, "query_data", args);
  expect(result).toMatchObject({ kind: "answer", model: { untrusted_data: expect.any(String) } });
  if (result.kind !== "answer") throw Error();
  expect(result.card).toBeUndefined();
  expect((result.model as { totals: object }).totals).not.toHaveProperty("percent");
  expect(await run({ ...owner, userText: "List attendance" }, "query_data", args)).not.toHaveProperty("card.type");
  expect(await run(owner, "query_data", { ...args, show: true })).toMatchObject({ card: { type: "report" } });
});
it("returns person highlights for each role, keeping fees out of teacher reports", async () => {
  for (const id of [ids.owner, ids.adminGeeta, ids.teacherMath, ids.student, ids.parent]) {
    const ctx = await context(id);
    const name = id === ids.student || id === ids.parent ? (await viewer(ctx)).name : String((await read(ctx,"students")).rows[0].student_id);
    const answer = await run(ctx, "person_report", { name, kind: "student" });
    expect(answer).toMatchObject({ kind: "answer", model: { highlights: { attendance: expect.any(Array), tests: expect.any(Array), weakest: expect.any(Array) } } });
    if (id === ids.teacherMath) expect(JSON.stringify(answer)).not.toContain("next_due");
  }
});
it("matches grouped lesson counts to the daily roster and grouped submissions to student rows", async () => {
  const rows = (await read(owner,"attendance")).rows;
  const measures = [{ column: "*", fn: "count" },{column:"classes",fn:"sum"},{column:"absent",fn:"sum"}];
  const result = await run(owner,"query_data",{dataset:"attendance",group_by:[{column:"date",period:"month"}],measures});
  if (result.kind !== "answer") throw Error();
  expect(result.model).toMatchObject({row_count:rows.length,distinct_students:new Set(rows.map(r=>r.student_id)).size});
  for(const row of owner.results!.all().at(-1)!.rows) {
    const month = rows.filter(r=>String(r.date).startsWith(String(row.date)));
    expect(row).toMatchObject({count:month.length,sum_classes:month.reduce((n,r)=>n+Number(r.classes),0),sum_absent:month.reduce((n,r)=>n+Number(r.absent),0)});
  }
  const tasks = (await read(owner,"submissions")).rows;
  const grouped = await read(owner,"submissions",{group_by:["status"]});
  for (const r of grouped.rows) expect(r.count).toBe(tasks.filter(t=>t.status===r.status).length);
});
it("reads only the role catalogue and checks the selected child", async () => {
  const assigned = execRows<{ id: string }>(await db.execute(sql`select batch_id id from batch_teachers where teacher_id=${ids.teacherMath}`)).map(r => r.id);
  for (const id of [ids.teacherMath, ids.adminGeeta, ids.student, ids.parent]) {
    const ctx = await context(id);
    for (const d of datasetsFor(ctx.scope.role)) {
      const r = await read(ctx, d.name);
      for (const row of r.rows) {
        expect(Object.values(row), d.name).not.toContain(undefined);
        if (id === ids.teacherMath && row.batch_id) expect(assigned).toContain(row.batch_id);
      }
    }
    if (id === ids.teacherMath) expect((await read(ctx, "batches")).rows.map(r => r.batch_id).sort()).toEqual(assigned.sort());
    if (id === ids.parent || id === ids.student) {
      expect((await read(ctx, "fees")).rows.length).toBeGreaterThan(0);
      expect(await run(ctx, "query_data", { dataset: "students" })).toMatchObject({ kind: "error" });
    }
  }
  const parent = await context(ids.parent);
  parent.child = ids.stuAarav;
  await expect(read(parent, "fees")).rejects.toThrow();
});

it("computes from full references, orders dates, preserves paise and re-reads chart inputs", async () => {
  const ref = (await read(owner, "payments", { group_by: ["date"], measures: [{ column: "net", fn: "sum" }], limit: 1, sort: { column: "date", direction: "desc" } })).ref;
  const args = { ref, label: "date", values: ["sum_net"], kind: "line" };
  const chart = await run(owner, "make_chart", args);
  if (chart.kind !== "answer" || chart.card?.type !== "chart") throw Error("Missing chart");
  expect(chart.card.labels).toEqual([...chart.card.labels].sort());
  expect(chart.card.labels.length).toBeGreaterThan(1);
  expect(chart.card.unit).toBe("rupees");
  expect(await refreshReport(owner, chart.card.source!)).toMatchObject({ series: chart.card.series });
  await expect(refreshReport(await context(ids.teacherMath), chart.card.source!)).rejects.toThrow();
  const top = await run(owner, "make_chart", { ...args, top: 2, kind: "bar" });
  if (top.kind !== "answer" || top.card?.type !== "chart") throw Error("Missing bar chart");
  expect(top.card.kind).toBe("line");
  expect(top.card.labels).toEqual(chart.card.labels);
  const total = await number(sql`select sum(amount_paise)/100.0 n from payments`);
  expect(top.card.series[0].values.reduce((n, v) => n + v, 0)).toBe(total);
  const operand = { ref, column: "sum_net" };
  for (const [operation, values, value] of [
    ["sum", [operand, 0.01, 0.02], total + 0.03], ["share", [operand, total], 100],
    ["difference", [operand, 0.1], total - 0.1], ["percentage_change", [80, 100], 25],
  ]) expect(await run(owner, "calculate", { operation, values })).toMatchObject({ model: { value } });
  await expect(run(owner, "calculate", { operation: "share", values: [operand, 0] })).rejects.toThrow(/zero/);
  const mixed = await read(owner, "instalments");
  await expect(run(owner, "make_chart", { ...args, ref: mixed.ref, values: ["amount", "instalment"] })).rejects.toThrow(/unit/);
});

it("treats yes on amounts and counts as positive, retaining exact values for ranks and explicit ranges",async()=>{
  const { query, querySchema }=await import("@/server/ai/agent/datasets/query");
  const fields=datasetsFor("super_admin").flatMap(d=>d.columns);
  for(const key of ["paid","refunded","balance","overdue","discount","absent","late","submitted","enrolled","low_attendance","stock","done","answered","votes","pending","rank","score","instalment","year","price"]){
    const col=fields.find(c=>c.key===key && (c.type==="number" || c.type==="rupees"))!;
    const values=[0,1,3,null];
    const ds={name:"sample",description:"Sample",perm:"assistant.use" as const,columns:[col],load:async()=>values.map(v=>({[key]:v}))};
    const count=async(value:unknown,op="is")=>(await query({...owner,results:new WorkResults()},ds,
      querySchema.parse({dataset:ds.name,filters:[{column:key,op,value}]}))).model.row_count;
    if(["rank","score","instalment","year","price"].includes(key)){
      expect(await count(1),key).toBe(1);
      continue;
    }
    for(const v of [1,"1","yes","TRUE",true]) expect(await count(v),key).toBe(2);
    for(const v of [0,"no",false]) expect(await count(v),key).toBe(1);
    expect(await count([1,1],"between"),key).toBe(1);
  }
});

it("returns correction hints, handles dates and matches incomplete names", async () => {
  await expect(read(owner, "fees", { columns: ["bogus"] })).rejects.toThrow(/overdue/);
  // "Overdue is 1" means "is overdue", never "exactly one rupee". It once answered that nobody was late.
  const late = await read(owner, "fees", { filters: [{ column: "overdue", op: "gt", value: 0 }] });
  expect(late.rows.length).toBeGreaterThan(0);
  for (const [column, value] of [["overdue", 1], ["overdue", "true"], ["overdue", "yes"]] as const)
    expect((await read(owner, "fees", { filters: [{ column, op: "is", value }] })).rows).toEqual(late.rows);
  expect((await read(owner, "fees", { filters: [{ column: "balance", op: "is", value: 0 }] })).rows.every(r => r.balance === 0)).toBe(true);
  await expect(read(owner, "enrolments", { filters: [{ column: "status", op: "is", value: "bogus" }] })).rejects.toThrow(/active/);
  const r = await read(owner, "students", { filters: [{ column: "student", op: "is", value: "aar    sha" }] });
  expect(r.basis).toContain("Aarav Demo Sharma");
  expect(r.rows).toHaveLength(1);
  await expect(read(owner, "payments", { from: "2026-02-30" })).rejects.toThrow(/date/);
  expect((await refreshReport(owner, { tool: "collections", args: {} })).type).toBe("chart");
});

it("accepts a total under its own column name and keeps a requested list as a list", async () => {
  const sum = (column: string) => [{ column, fn: "sum" }, { column: "student_id", fn: "count_distinct" }];
  const owed = [{ column: "balance", op: "gt", value: 0 }];
  const plain = await read(owner, "fees", { filters: owed, measures: sum("balance") });
  const named = await read(owner, "fees", { filters: owed, measures: sum("balance"), columns: ["balance", "student_id"], sort: { column: "balance", direction: "desc" } });
  expect(named.rows).toEqual(plain.rows);
  expect(named.columns.map(c => c.key)).toEqual(["sum_balance", "count_distinct_student_id"]);
  // Nothing to order in one total row.
  expect((await read(owner, "payments", { measures: [{ column: "net", fn: "sum" }], sort: { column: "date" } })).rows).toHaveLength(1);
  const list = await read(owner, "fees", { filters: owed, columns: ["student", "balance"], measures: sum("balance"), sort: { column: "sum_balance", direction: "desc" } });
  expect(list.rows).toHaveLength(await number(sql`select count(*) n from enrolments where status='active'`) - (await read(owner, "fees", { filters: [{ column: "balance", op: "lte", value: 0 }] })).rows.length);
  expect(list.rows.map(r => r.balance)).toEqual(list.rows.map(r => Number(r.balance)).sort((a, b) => b - a));
  expect(list.rows.reduce((n, r) => n + Number(r.balance), 0)).toBeCloseTo(Number(plain.rows[0].sum_balance), 2);
  const batches = await read(owner, "fees", { group_by: ["batch"], measures: [{ column: "balance", fn: "sum" }], columns: ["batch", "balance", "student"], sort: { column: "balance", direction: "desc" } });
  expect(batches.columns.map(c => c.key)).toEqual(["batch", "sum_balance"]);
  await expect(read(owner, "fees", { measures: sum("balance"), sort: { column: "bogus" } })).rejects.toThrow(/sum_balance/);
});

it("keeps student names behind the outbound model boundary", async () => {
  const result = await run(owner, "query_data", { dataset: "students", filters: [{ column: "student", op: "is", value: "Aarav" }] });
  if (result.kind !== "answer") throw Error("Missing student");
  const boundary = new Boundary({ names: new Set(await rosterNames(db, owner.scope)) });
  const text = JSON.stringify(result.model);
  expect(text).toContain("Aarav Demo Sharma");
  const messages = outbound(boundary, [{ role: "tool", tool_call_id: "example", content: text }]);
  expect(JSON.stringify(messages)).not.toMatch(/Aarav|Sharma/i);
});

it("supports all filter operators and rejects an untrusted chart input", async () => {
  const all = await read(owner, "payments");
  for (const [op, value, expected] of [
    ["is", "cash", all.rows.filter(r => r.mode === "cash")],
    ["not", "cash", all.rows.filter(r => r.mode !== "cash")],
    ["contains", "as", all.rows.filter(r => r.mode === "cash")],
    ["in", ["cash", "upi"], all.rows.filter(r => r.mode === "cash" || r.mode === "upi")],
    ["gt", 9000, all.rows.filter(r => Number(r.net) > 9000)],
    ["gte", 9000, all.rows.filter(r => Number(r.net) >= 9000)],
    ["lt", 9000, all.rows.filter(r => Number(r.net) < 9000)],
    ["lte", 9000, all.rows.filter(r => Number(r.net) <= 9000)],
    ["between", [9000,10000], all.rows.filter(r => Number(r.net) >= 9000 && Number(r.net) <= 10000)],
  ] as const) {
    const column = ["is", "not", "contains", "in"].includes(op) ? "mode" : "net";
    expect((await read(owner, "payments", { filters: [{ column, op, value }] })).rows).toEqual(expected);
  }
  await expect(refreshReport(owner, { tool: "make_chart", args: { input: { tool: "record_fee", args: {} } } })).rejects.toThrow();
});

it("compares like attendance windows, combines risk signals and gives concrete next steps", () => {
  const days = ["01","02","03","08","09","10"].map((d,i)=>({
    batch:"Morning",batch_id:"b",student:"Riya",student_id:"r",date:"2026-12-"+d,classes:i===3?4:1,absent:i===3?3:0
  }));
  const data = {
    days,trend:[],dues:[],risk:[],
    marks:[1,2].map(i=>({student_id:"r",score:i,maximum:10})),
    fees:[{student_id:"r",student:"Riya",batch:"Morning",overdue:12.34,overdue_since:"2026-11-30"}],
    parts:[1,2,3].map(i=>({student_id:i,test:"Mock",test_id:"t",subject:"Maths",topic:"Ratios",maximum:10,score:3})),
    batches:[{status:"active",batch:"Morning",course:"Maths",capacity:30,enrolled:30}],
    homework:[{teacher:"M",batch:"Morning",homework:"Fractions",total:20,done:8,date:"2026-12-10"}],
    enquiries:[{name:"Riya",date:"2026-12-09",status:"pending"}],
  };
  const {lines,gaps} = insightLines(data,"2026-12-14","2026-12-08",false);
  expect(lines).toHaveLength(7);
  expect(lines.every(l=>l.next.length>5 && /\d/.test(l.detail))).toBe(true);
  expect(lines.find(l=>l.topic==="Attendance")!.detail).toContain("100% to 50%");
  expect(lines.find(l=>l.topic==="Student follow-up")!.detail).toMatch(/66\.7% attendance.*9 lessons.*15% marks.*12.34 overdue/);
  expect(gaps.join(" ")).toContain("Teacher checks are not recorded");
  const sparse = insightLines({days:days.slice(0,2),trend:[],parts:data.parts.slice(0,2)},"2026-12-14","2026-12-08",false);
  expect(sparse.lines).toHaveLength(0);
  expect(sparse.gaps).toHaveLength(2);
});
it("refreshes insights with current permissions and never ranks another child",async () => {
  const all = await run(owner,"insights",{period:"this_month"});
  if(all.kind!=="answer" || all.card?.type!=="report") throw Error();
  expect((await refreshReport(owner,all.card.source!)).title).toBe("Needs attention");
  const teacher = await context(ids.teacherMath);
  expect(await run(teacher,"insights",{topic:"dues"})).toMatchObject({kind:"error"});
  expect(JSON.stringify(await run(teacher,"insights",{}))).not.toMatch(/overdue fees|unpaid instalment|₹/i);
  for(const user of [ids.parent,ids.student]) {
    const ctx = await context(user);
    expect(await run(ctx,"insights",{topic:"batches"})).toMatchObject({kind:"error"});
    const result = await run(ctx,"insights",{});
    expect(result.kind).toBe("answer");
    expect(JSON.stringify(result)).not.toMatch(/rank|Aarav|Meera|batch_average|participants/i);
  }
  await expect(run({...await context(ids.parent),child:ids.stuAarav},"insights",{})).rejects.toThrow();
});
it("reports the whole queue, orders urgent items, and flags one strong risk without ranking families",()=>{
  const fees=Array.from({length:30},(_,i)=>({student_id:String(i),student:"Student "+i,overdue:100.01,overdue_since:"2026-11-12"}));
  const batches=[{status:"active",batch:"Empty",capacity:3,enrolled:0},{status:"active",batch:"Full",capacity:3,enrolled:3}];
  const marks=[{student_id:"1",student:"One",date:"2026-10-01",score:6,maximum:20},
    {student_id:"2",student:"Two",date:"2026-09-01",score:16,maximum:20}];
  const days=["01","02","03","08","09","10"].map((d,i)=>({
    date:"2026-12-"+d,batch:"Morning",batch_id:"b",student_id:"3",student:"Three",classes:100,absent:i>=3?11:10
  }));
  const {sections}=insightLines({fees,dues:[],days,marks,risk:[],trend:[],batches},"2026-12-14","2026-12-08",false);
  expect(sections.find(s=>s.heading==="Dues")).toMatchObject({count:30,students:30,overdue:3000.30,text:expect.stringMatching(/30 .*3,000.30/)});
  const secondAccount={...fees[0],overdue:0.01};
  expect(insightLines({fees:[...fees,secondAccount],dues:[]},"2026-12-14","2026-12-08",false).sections[0])
    .toMatchObject({students:30,count:31,overdue:3000.31});
  expect(sections.find(s=>s.heading==="Student follow-up")?.items.map(i=>i.detail)).toEqual([expect.stringContaining("One · 30%")]);
  expect(sections.find(s=>s.heading==="Capacity")?.items[0].detail).toContain("Full");
  expect(sections.some(s=>s.heading==="Attendance")).toBe(false);
  const missed=[1,2,3].map(d=>({date:"2026-12-0"+d,student_id:"4",student:"Four",classes:1,absent:1}));
  expect(insightLines({days:missed,risk:[]},"2026-12-14","2026-12-08",false).lines[0].detail).toContain("3 consecutive absences");
});

it("identifies the learner who missed the last three marked days in the demo roster",async()=>{
  const ctx={...owner,now:new Date(+owner.now+7*86400000)};
  const today=todayIST(ctx.now);
  const dates=[0,1,2].map(n=>addDays(today,-n));
  const sheets=await db.insert(attendanceSheets).values(dates.map(sheetDate=>({
    sheetDate,batchId:ids.batchGnMaths10,branchId:ids.geeta,rosterSize:3,
  }))).returning();
  await db.insert(attendanceExceptions).values(sheets.map(s=>({sheetId:s.id,studentId:ids.stuAarav,code:"absent" as const})));
  const result=await run(ctx,"insights",{topic:"risk"});
  if(result.kind!=="answer" || result.card?.type!=="report") throw Error();
  const alerts=result.card.sections.find(s=>s.heading==="Student follow-up")?.rows ?? [];
  expect(alerts.filter(r=>String(r[0]).includes("consecutive absences")).map(r=>r[0]))
    .toEqual([expect.stringMatching(/Aarav .*3 consecutive absences/)]);
});

it("expands a saved alias with blank optional fields and ignores a class with a legacy sheet",async()=>{
  const ctx={...owner,now:new Date(+owner.now+11*86400000)};
  const yesterday=addDays(todayIST(ctx.now),-1);
  await db.insert(attendanceSheets).values({batchId:ids.batchGnMaths10,branchId:ids.geeta,sheetDate:yesterday,rosterSize:3}).onConflictDoNothing();
  await updatePreference(db,owner.scope,"Call the Class 10 Morning batch M1",false);
  const records=await read(owner,"attendance",{filters:[{column:"batch",op:"is",value:"M1"}],from:"",to:"",columns:[]});
  expect(records.rows.length).toBeGreaterThan(0);
  expect(new Set(records.rows.map(r=>r.batch))).toEqual(new Set(["Class 10 Morning"]));
  await db.insert(timetableOccurrences).values([ids.batchGnMaths10,ids.batchGnScience12].map(batchId=>({
    batchId,branchId:ids.geeta,date:yesterday,subject:batchId===ids.batchGnMaths10?"Sheet check Maths":"Sheet check Science",startMin:300,endMin:350,status:"scheduled" as const,
  })));
  const report=await run(ctx,"insights",{topic:"classes"});
  if(report.kind!=="answer"||report.card?.type!=="report") throw Error();
  const rows=report.card.sections.find(s=>s.heading==="Missing attendance")?.rows??[];
  expect(rows.filter(r=>String(r[0]).includes("Sheet check")).map(r=>r[0])).toEqual([expect.stringContaining("Sheet check Science")]);
});

it("defaults to the India month and returns only per-person totals for a year unless one learner is selected",async()=>{
  const to=todayIST(owner.now), from=addDays(to,-364);
  const current=await read(owner,"attendance");
  expect(current.basis).toContain("Current month to date");
  expect(current.rows.every(r=>String(r.date).slice(0,7)===to.slice(0,7))).toBe(true);
  const daily=await attendance(owner,{from,to});
  const year=await read(owner,"attendance",{from,to});
  expect(year.rows.length).toBe(new Set(daily.map(r=>r.student_id+r.batch_id)).size);
  for(const row of year.rows) {
    expect(row).not.toHaveProperty("date");
    const days=daily.filter(r=>r.batch_id===row.batch_id&&r.student_id===row.student_id);
    for(const k of ["classes","absent","present","late","medical","leave"] as const)
      expect(row[k]).toBe(days.reduce((n,r)=>n+r[k],0));
  }
  const one=await read(owner,"attendance",{from,to,filters:[{column:"student_id",op:"is",value:ids.stuAarav}]});
  expect(one.rows.map(r=>r.date)).toEqual(daily.filter(r=>r.student_id===ids.stuAarav).map(r=>r.date));
});
