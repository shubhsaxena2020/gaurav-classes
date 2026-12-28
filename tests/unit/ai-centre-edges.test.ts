import { beforeAll, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { attendanceSheets, closures, tests, timetableOccurrences, branches, batches, students, enrolments, feeInstalments, payments, refunds, users } from "@/db/schema";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { resolveStudent } from "@/server/ai/agent/resolve";
import { toolByName, type ToolCtx } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";
import "@/server/ai/agent/data";

const branchId=ids.geeta, batchId=ids.batchGnMaths10;
let db:DB, ctx:ToolCtx, studentId:string, enrolmentId:string;
const first="2024-03-01T00:00:00+05:30";
beforeAll(async()=>{
  db=await createTestDb("multi");
  ctx={db,scope:makeScope((await loadAuthedUser(db,ids.owner))!),ip:"",now:new Date(first)};
  const [p]=await db.insert(students).values([
    {branchId,name:"Mira Rao",phone:"9712011111",guardianName:"Guardian One"},
    {branchId,name:"Mira Rao",phone:"9712011112"},
    {branchId,name:"Arun Sen",phone:"9712011111",guardianName:"Guardian Two"},
    {branchId,name:"Nila Bose",phone:""},
  ]).returning();
  studentId=p.id;
  const [e]=await db.insert(enrolments).values({studentId,batchId,branchId,joinedOn:"2023-01-01",status:"dropped",baseFeePaise:100000,totalFeePaise:100000}).returning();
  enrolmentId=e.id;
  await db.update(enrolments).set({status:"active",joinedOn:"2023-04-01"}).where(eq(enrolments.id,e.id));
  const amounts:[string,number][]=[["2023-03-31",5],["2023-04-01",10],["2024-01-31",20],["2024-02-20",30],["2024-02-21",40],["2024-02-29",50],["2024-02-29",50],["2024-03-01",200]];
  const receipts=await db.insert(payments).values(amounts.map(([receivedOn,amount],i)=>({
    receivedOn,amountPaise:amount*100,branchId,studentId,enrolmentId,mode:i%2?"upi" as const:"cash" as const,receiptNo:90001+i,
  }))).returning();
  await db.insert(refunds).values({branchId,enrolmentId,paymentId:receipts[6].id,amountPaise:5000,mode:"cash",refundedOn:"2024-03-01",reason:"Duplicate entry"});
  await db.update(enrolments).set({baseFeePaise:80000,discountPaise:5000,totalFeePaise:75000}).where(eq(enrolments.id,e.id));
  await db.insert(feeInstalments).values([{branchId,enrolmentId,seq:1,dueOn:"2024-02-01",amountPaise:25000},{branchId,enrolmentId,seq:2,dueOn:"2024-04-01",amountPaise:50000}]);
  await db.update(batches).set({name:"Morning renamed"}).where(eq(batches.id,batchId));
  await db.update(users).set({active:false}).where(eq(users.id,ids.teacherMath));
},180000);
const filter=(column:string,value:string)=>({filters:[{column,op:"is",value}]});
async function read(dataset:string,opts:object,now=first){
  const t=toolByName("query_data")!,results=new WorkResults();
  const r=await t.prepare({...ctx,results,now:new Date(now)},t.schema.parse({dataset,...opts}));
  if(r.kind!=="answer") throw Error(JSON.stringify(r));
  return results.all()[0].rows;
}
it("asks between names, normalises variants and never identifies a family by a shared phone",async()=>{
  const result=await toolByName("person_report")!.prepare(ctx,{name:"Mira Rao"});
  expect(result.kind).toBe("clarify");
  if(result.kind==="clarify") expect(new Set(result.options).size).toBe(2);
  const choices=await resolveStudent(db,ctx.scope,"Mira Rao");
  if(!("clarify" in choices)) throw Error("Expected two names");
  expect(choices.options.join(" ")).not.toMatch(/phone|1111|1112/);
  for(const option of choices.options) expect(await resolveStudent(db,ctx.scope,option)).toMatchObject({ok:true});
  for(const variant of ["Arun Sen"," arun   SEN ","Sen, Arun"]) {
    const r=await resolveStudent(db,ctx.scope,variant);
    expect(r).toMatchObject({ok:true,value:{name:"Arun Sen"}});
  }
  const shared=await read("students",filter("student","Arun Sen"));
  expect(shared).toHaveLength(1);
  expect(shared[0].student_id).not.toBe(studentId);
  expect(shared[0].phone_status).toBe("shared");
  expect(await read("students",filter("student","Nila Bose"))).toMatchObject([{phone_status:"missing"}]);
  expect(await resolveStudent(db,ctx.scope,studentId,{batchId:ids.batchGnScience12})).toMatchObject({ok:false});
});
it("uses current names, the returning enrolment, the revised price and inactive teacher status",async()=>{
  expect(await read("enrolments",filter("student_id",studentId))).toEqual([expect.objectContaining({status:"active",date:"2023-04-01",batch:"Morning renamed"})]);
  expect(await read("teachers",filter("id",ids.teacherMath))).toEqual([expect.objectContaining({status:"inactive"})]);
  expect(await read("fees",filter("student_id",studentId))).toEqual([expect.objectContaining({total:750,paid:355,balance:395,overdue:0})]);
  const rows=await read("instalments",filter("student_id",studentId));
  expect(rows.find(r=>r.instalment===1)).toMatchObject({paid:250,balance:0,status:"paid"});
  expect(rows.find(r=>r.instalment===2)).toMatchObject({paid:105,balance:395,status:"partial"});
});
const periods:[string,object,number,string?][]=[
  ["yesterday",{period:"yesterday"},100],["this week",{period:"this_week"},250],["last week",{period:"last_week"},70],
  ["since Monday",{period:"since_monday"},250],["last 7 days",{period:"past_7_days"},250],
  ["till date",{period:"till_date"},355],["the 1st",{period:"first_day"},150],
  ["today",{period:"today"},150],["this month",{period:"this_month"},150],["last month",{period:"last_month"},170],
  ["session",{period:"session"},350],["since the 1st",{from:"2024-03-01",to:"today"},150],
  ["past 10 days",{period:"past_10_days"},290],["31st",{from:"2024-01-31",to:"2024-01-31"},20],
  ["29 February",{from:"2024-02-29",to:"2024-02-29"},100],
  ["before India midnight",{period:"today"},100,"2024-02-29T18:29:59.999Z"],
  ["at India midnight",{period:"today"},150,"2024-02-29T18:30:00Z"],
  ["before session",{period:"session"},5,"2023-03-31T18:29:59Z"],
  ["first day of session",{period:"session"},10,"2023-03-31T18:30:00Z"],
];
it.each(periods)("checks net receipts for %s",async(label,args,expected,now)=>{
  const [r]=await read("payments",{...filter("student_id",studentId),...args,measures:[{column:"net",fn:"sum"}]},now);
  console.log("ACTUAL",label,expected,r.sum_net);
  expect(r.sum_net).toBe(expected);
});
it("reads every record when the period is any, also next to empty or exact dates",async()=>{
  const net={...filter("student_id",studentId),measures:[{column:"net",fn:"sum"}]};
  const [all]=await read("payments",net);
  const [any]=await read("payments",{...net,period:"any",from:"",to:""});
  expect(any.sum_net).toBe(all.sum_net);
  const [exact]=await read("payments",{...net,period:"any",from:"2024-02-29",to:"2024-02-29"});
  expect(exact.sum_net).toBe(100);
  expect(await read("batches",{period:"any",from:"",to:""})).toEqual(await read("batches",{}));
  await expect(read("batches",{period:"today"})).rejects.toThrow(/period any/);
});
it("rejects impossible dates and conflicting periods",async()=>{
  await expect(read("payments",{from:"2025-02-29"})).rejects.toThrow();
  await expect(read("payments",{from:"2024-01-01",period:"today"})).rejects.toThrow();
});
async function answer(dataset:string,opts:object={},actor=ctx){
  const tool=toolByName("query_data")!;
  const r=await tool.prepare({...actor,results:new WorkResults()},tool.schema.parse({dataset,show:true,...opts}));
  if(r.kind!=="answer") throw Error(JSON.stringify(r));
  return r.model as {basis:string;facts?:{attendance_percent:number|null}};
}
it("names the India period and uses the Monday to Sunday containing Diwali",async()=>{
  const a=await answer("payments",{period:"diwali_week"},{...ctx,now:new Date("2026-12-28")});
  expect(a.basis).toMatch(/Diwali week.*2026-11-02 through 2026-11-08/);
  expect((await answer("payments",{period:"last_week"})).basis).toMatch(/Last week.*2024-02-19 through 2024-02-25/);
  await expect(read("payments",{period:"diwali_week"})).rejects.toThrow(/date of Diwali/);
});
it("asks about typos and shared phone endings, respects the selected record and never infers appearance",async()=>{
  const t=toolByName("person_report")!;
  const find=(name:string,by?:string)=>t.prepare({...ctx,results:new WorkResults()},t.schema.parse({name,by}));
  for(const [name,by] of [["Sen"],["Aru","nickname"],["Guardian Two","guardian"]]){
    expect(await find(name,by)).toMatchObject({kind:"answer",model:{name:"Arun Sen"}});
  }
  expect(await find("1112")).toMatchObject({kind:"answer",model:{name:"Mira Rao"}});
  for (const name of ["1111","Rao","Arun Senn"]) {
    const r=await find(name);
    if(r.kind!=="clarify") throw Error(name);
    expect(r.options).toHaveLength(name==="Arun Senn"?1:2);
    expect(r.options.join(" ")).not.toContain("97120");
    expect(await find(r.options[0])).toMatchObject({kind:"answer"});
  }
  await expect(find("the tall boy in SSC")).rejects.toThrow(/appearance/);
  await expect(find("Bunty","nickname")).rejects.toThrow(/registered name/);
  const teacher={...ctx,scope:{...ctx.scope,role:"teacher" as const}};
  await expect(t.prepare(teacher,{name:"1112",by:"phone_suffix"})).rejects.toThrow();
});
it("explains empty branches, empty batches, unmarked tests, a holiday and incomplete registers",async()=>{
  const [branch]=await db.insert(branches).values({name:"New centre",code:"FRESH"}).returning();
  const fresh={...ctx,scope:{...ctx.scope,all:false,branchIds:[branch.id]}};
  expect((await answer("students",{},fresh)).basis).toMatch(/add.*student/i);
  const [original]=await db.select().from(batches).where(eq(batches.id,batchId));
  await db.insert(batches).values({branchId,name:"Unfilled",programmeId:original.programmeId});
  expect((await answer("batches",filter("batch","Unfilled"))).basis).toMatch(/no students.*enrol/i);
  await db.insert(tests).values({branchId,batchId,title:"Untaken",startsAt:new Date("2024-02-27"),endsAt:new Date("2024-02-28"),durationMin:20});
  expect((await answer("tests",filter("test","Untaken"))).basis).toMatch(/no marks.*submission/i);
  expect((await answer("test_results",filter("test","Untaken"))).basis).toMatch(/no matching marks.*submissions/i);
  await db.insert(closures).values({branchId,title:"Winter break",dateFrom:"2024-02-19",dateTo:"2024-02-25"});
  const holiday=await answer("attendance",{period:"last_week",...filter("batch","Morning renamed")});
  expect(holiday.basis).toMatch(/holiday.*next/i);
  expect(holiday.facts?.attendance_percent).toBeNull();
  const [lesson]=await db.insert(timetableOccurrences).values([540,640].map(startMin=>({
    branchId,batchId,startMin,endMin:startMin+50,date:"2024-02-29"
  }))).returning();
  await db.insert(attendanceSheets).values({branchId,batchId,occurrenceId:lesson.id,sheetDate:"2024-02-29",rosterSize:1});
  const half=await answer("attendance",{period:"yesterday",...filter("batch","Morning renamed")});
  expect(half.basis).toMatch(/1 of 2.*mark.*remaining/i);
});
