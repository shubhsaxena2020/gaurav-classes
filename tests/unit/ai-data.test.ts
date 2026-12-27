import { beforeAll, expect, it } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { execRows } from "@/server/attendance";
import { toolsFor, toolDefs, type ToolCtx } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";
import { datasetsFor } from "@/server/ai/agent/data";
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
  expect(await run({ ...owner, userText: "List attendance" }, "query_data", args)).toMatchObject({ card: { type: "report" } });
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
  expect(top.card.labels.at(-1)).toBe("Others");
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

it("returns correction hints, handles dates and matches incomplete names", async () => {
  await expect(read(owner, "fees", { columns: ["bogus"] })).rejects.toThrow(/overdue/);
  await expect(read(owner, "enrolments", { filters: [{ column: "status", op: "is", value: "bogus" }] })).rejects.toThrow(/active/);
  const r = await read(owner, "students", { filters: [{ column: "student", op: "is", value: "aar    sha" }] });
  expect(r.basis).toContain("Aarav Demo Sharma");
  expect(r.rows).toHaveLength(1);
  await expect(read(owner, "payments", { from: "2026-02-30" })).rejects.toThrow(/date/);
  expect((await refreshReport(owner, { tool: "collections", args: {} })).type).toBe("chart");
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
    fees:[{student_id:"r",student:"Riya",batch:"Morning",overdue:12.34,next_due:"2026-11-30"}],
    parts:[1,2,3].map(i=>({student_id:i,test:"Mock",test_id:"t",subject:"Maths",topic:"Ratios",maximum:10,score:3})),
    batches:[{status:"active",batch:"Morning",course:"Maths",capacity:30,enrolled:30}],
    homework:[{teacher:"M",batch:"Morning",homework:"Fractions",total:20,done:8,date:"2026-12-10"}],
    enquiries:[{name:"Riya",date:"2026-12-09",status:"pending"}],
  };
  const {lines,gaps} = insightLines(data,"2026-12-14","2026-12-08",false);
  expect(lines).toHaveLength(7);
  expect(lines.every(l=>l.next.length>5 && /\d/.test(l.detail))).toBe(true);
  expect(lines.find(l=>l.topic==="Attendance")!.detail).toContain("100% to 50%");
  expect(lines.find(l=>l.topic==="Student follow-up")!.detail).toMatch(/50% attendance.*15% marks.*12.34 overdue/);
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
