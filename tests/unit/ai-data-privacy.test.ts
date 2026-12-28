import { beforeAll, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { homework, students, users, teacherRemarks } from "@/db/schema";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { runTurn } from "@/server/ai/agent/loop";
import type { ChatLlm } from "@/server/ai/agent/llm";
import { toolByName } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";
import { todayIST } from "@/lib/money";

let db:DB, scope:Scope;
beforeAll(async()=>{
  db=await createTestDb("multi");
  scope=makeScope((await loadAuthedUser(db,ids.adminGeeta))!);
  await setSwitch(db,makeScope((await loadAuthedUser(db,ids.owner))!),ids.geeta,"assistant",true);
  await db.update(students).set({school:"Secret School",guardianName:"Guardian Canary",guardianPhone:"9478123456"}).where(eq(students.id,ids.stuDemo));
  await db.update(users).set({name:"Parent Canary"}).where(eq(users.id,ids.parent));
  await db.insert(homework).values({branchId:ids.geeta,batchId:ids.batchGnMaths10,title:"Fractions",details:"Private street address",dueOn:todayIST(),createdBy:ids.teacherMath});
  await db.insert(teacherRemarks).values({branchId:ids.geeta,studentId:ids.stuDemo,teacherId:ids.teacherMath,body:"Keep practising."});
},180000);

// Capture the actual outbound messages at the provider interface. The model double chooses columns, never sees the database.
const questions = [
  ["Which batches is Demo Student in?","students","batches"],
  ["Is Demo Student active?","students","status"],
  ["When did Demo Student join?","enrolments","batch date"],
  ["What is Demo Student's full fee?","fees","total"],
  ["How much has Demo Student paid?","fees","paid"],
  ["What is Demo Student's balance?","fees","balance"],
  ["Which instalments are due for Demo Student?","instalments","date balance status"],
  ["Which homework is pending for Demo Student?","submissions","homework date status"],
  ["What did the teacher say about Demo Student?","remarks","date remark"],
  ["How many batches does Demo Student attend?","students","enrolled"],
];
it.each(questions)("%s",async(question,dataset,fields)=>{
  const columns=fields.split(" ");
  const bodies:string[]=[];
  const llm:ChatLlm={name:"demo",model:"demo",async chat(messages){
    const body=JSON.stringify(messages);
    expect(body).not.toMatch(/Demo Student|Guardian Canary|Parent Canary|9478123456|9000000021|Secret School|Private street address/);
    const result=messages.findLast(m=>m.role==="tool");
    if(result) {
      bodies.push(String(result.content));
      return {content:"The record is available.",toolCalls:[]};
    }
    const token=String(messages.at(-1)?.content).match(/\[STU_[^\]]+\]/)?.[0];
    expect(token).toBeTruthy();
    const filters:object[]=[{column:"student",op:"is",value:token}];
    if(dataset==="submissions") filters.push({column:"status",op:"is",value:"pending"});
    return {content:null,toolCalls:[{type:"function",id:"read",function:{name:"query_data",arguments:JSON.stringify({dataset,columns,filters})}}]};
  }};
  await runTurn({db,scope,ip:"",now:new Date(),llm},question);
  expect(bodies.length).toBeGreaterThan(0);
  const output=JSON.parse(bodies[0].split("\n")[1]);
  expect(output.sample?.length,JSON.stringify(output)).toBeGreaterThan(0);
  expect(Object.keys(output.sample[0])).toEqual(columns);
  expect(Object.keys(output.totals).every(k=>columns.includes(k))).toBe(true);
  expect(output.facts).toBeUndefined();
  expect(bodies.join("")).not.toContain(ids.stuDemo);
  console.log("FIELDS",dataset,Object.keys(output.sample[0]).join(","));
});
it("keeps ids, school and parent names out of default samples and invalid-value suggestions",async()=>{
  const t=toolByName("query_data")!;
  for(const dataset of ["parents","students"]) {
    const ctx={db,scope,ip:"",now:new Date(),results:new WorkResults()};
    const result=await t.prepare(ctx,{dataset});
    if(result.kind!=="answer") throw Error("Missing records");
    expect(JSON.stringify(result.model)).not.toMatch(/Parent Canary|Secret School|[a-f0-9]{8}-[a-f0-9]{4}-/i);
    expect(ctx.results.all()[0].rows.length).toBeGreaterThan(0);
    if(dataset==="parents") {
      await expect(t.prepare(ctx,{dataset,filters:[{column:"name",op:"is",value:"No such parent"}]})).rejects.toThrow(/^No such name\.$/);
    }
  }
});
