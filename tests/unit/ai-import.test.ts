import { beforeAll, expect, it } from "vitest";
import { Workbook } from "exceljs";
import { eq, like } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { students, enrolments, batches } from "@/db/schema";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { saveAttachment } from "@/server/ai/agent/files";
import { WorkResults } from "@/server/ai/agent/work";
import { runTurn } from "@/server/ai/agent/loop";
import { toolByName } from "@/server/ai/agent/tools";
import { cancelPending, confirmPending } from "@/server/ai/agent/pending";
import type { ChatLlm } from "@/server/ai/agent/llm";

let db:DB, scope:Scope, batch:string;
beforeAll(async()=>{
  db=await createTestDb("multi");
  scope=makeScope((await loadAuthedUser(db,ids.adminGeeta))!);
  await setSwitch(db,makeScope((await loadAuthedUser(db,ids.owner))!),ids.geeta,"assistant",true);
  [ {id:batch} ]=await db.insert(batches).values({name:"New group",programmeId:ids.progBank,branchId:ids.geeta,capacity:200}).returning();
},180000);
const pupils=()=>db.select().from(students).where(like(students.name,"Import %"));
const members=()=>db.select().from(enrolments).where(eq(enrolments.batchId,batch));
async function upload(rows:(string|number)[][]) {
  const book=new Workbook();
  book.addWorksheet("Admissions").addRows(rows);
  const bytes=await book.xlsx.writeBuffer();
  return (await saveAttachment(db,scope,new File([new Uint8Array(bytes)],"roll.xlsx"))).id;
}
async function turn(file?:string) {
  const sent:string[]=[];
  const llm:ChatLlm={name:"demo",model:"demo",async chat(messages) {
    sent.push(JSON.stringify(messages));
    if(sent.length>1) return {content:"Check the preview.",toolCalls:[]};
    return {content:null,toolCalls:[{id:"a",type:"function",function:{name:"do_action",
      arguments:JSON.stringify({action:file?"import_students":"undo",values:{}})}}]};
  }};
  const r=await runTurn({db,scope,ip:"",now:new Date(),attachments:file?[file]:[],llm},file?"Import the attached Excel list.":"Undo the import.");
  expect(sent.join("")).not.toMatch(/Import Ishita|97123456|Sample Guardian/);
  const preview=r.cards.find(c=>c.type==="preview");
  if(!preview) throw Error(JSON.stringify([r.text,r.cards]));
  return preview;
}
const inputs:(string|number)[][][]=[
  [["Student name","Student mobile","Batch"],["Import Ishita",9712345601,"New group"],["Import Arun",9712345602,"New group"]],
  [["Class register"],[],["Group","Mobile Number","Full Name","Grade"],["New group","+91 97123 45603","Import Nidhi","10"]],
  [["School","Student","Contact number","Parent Name","Batch Name"],["Sample School","Import Ria","09712345604","Sample Guardian","new GROUP"]],
  [["Serial","phone","name"],...Array.from({length:60},(_,i)=>[i+1,9712350000+i,"Import Pupil "+i])],
  [["NAME","Phone Number","BATCH","Guardian Mobile"],["Import Shiv","9712345605","New group","9712345606"],["Import Isha","9712345605","New group",""]],
];
it.each(inputs.map((rows,i)=>({i,rows})))("imports layout $i once and undoes every row",async({rows,i})=>{
  const file=await upload(rows);
  const card=await turn(file);
  expect(JSON.stringify(card.preview)).toContain("Recognised");
  if(i===4) expect(JSON.stringify(card.preview)).toMatch(/share a mobile/);
  expect(await pupils()).toHaveLength(0);
  expect(await confirmPending(db,scope,card.actionId)).toMatchObject({ok:true});
  expect(await confirmPending(db,scope,card.actionId)).toMatchObject({ok:true,replayed:true});
  const count=[2,1,1,60,2][i];
  expect(await pupils()).toHaveLength(count);
  expect(await members()).toHaveLength(i===3?0:count);
  const back=await turn();
  expect(await confirmPending(db,scope,back.actionId)).toMatchObject({ok:true});
  expect(await pupils()).toHaveLength(0);
  expect(await members()).toHaveLength(0);
});
it("lists row numbers for missing phones, duplicates and unknown batches without saving",async()=>{
  const file=await upload([["Name","Phone","Batch"],["Import One","","Missing"],["Import Two","9712345678","New group"],["Import Two","9712345678","New group"]]);
  const tool=toolByName("do_action")!,args={action:"import_students",values:{}};
  const result=await tool.prepare({db,scope,ip:"",now:new Date(),attachments:[file]},args);
  expect(result.kind).toBe("clarify");
  for(const issue of ["Row 2","mobile","Unknown","Row 4","Same student"]) expect(JSON.stringify(result)).toContain(issue);
  const teacher=makeScope((await loadAuthedUser(db,ids.teacherMath))!);
  await expect(tool.prepare({db,scope:teacher,ip:"",now:new Date(),attachments:[file]},args)).rejects.toThrow();
  expect(await pupils()).toHaveLength(0);
});
it("uses whole-sheet validation if a workbook was already read as a table",async()=>{
  const file=await upload([["Name","Mobile","Batch"],["Import Tara","9712399999","New group"]]);
  const cards:unknown[]=[];
  const ctx={db,scope,ip:"",now:new Date(),attachments:[file],results:new WorkResults(),emit:(event:unknown)=>cards.push(event)};
  await toolByName("read_attachment")!.prepare(ctx,{});
  const result=await toolByName("preview_attached_students")!.prepare(ctx,{ref:ctx.results.all()[0].ref});
  expect(result.kind).toBe("answer");
  expect(JSON.stringify(cards)).toContain("Recognised");
  expect(await pupils()).toHaveLength(0);
});
it("supports cancel, rejects replay from another upload and refuses undo after a later edit",async()=>{
  const file=await upload(inputs[0]);
  const first=await turn(file);
  expect(await cancelPending(db,scope,first.actionId)).toBe(true);
  expect(await pupils()).toHaveLength(0);
  const second=await turn(file), rival=await turn(file);
  expect(await confirmPending(db,scope,second.actionId)).toMatchObject({ok:true});
  expect(await confirmPending(db,scope,rival.actionId)).toMatchObject({ok:false});
  const back=await turn();
  await db.update(students).set({school:"New school"}).where(eq(students.name,"Import Ishita"));
  expect(await confirmPending(db,scope,back.actionId)).toMatchObject({ok:false});
  expect(await pupils()).toHaveLength(2);
  expect(await members()).toHaveLength(2);
});
