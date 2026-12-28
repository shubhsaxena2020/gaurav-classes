import { beforeAll, expect, it, vi } from "vitest";
import { Workbook } from "exceljs";
import { eq, like } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { agentWork, students, enrolments, batches } from "@/db/schema";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { parseAttachment, saveAttachment } from "@/server/ai/agent/files";
import { strToU8, zipSync } from "fflate";
import type { AgentEvent } from "@/server/ai/agent/events";
import { documents } from "../../scripts/ai-eval/fixtures/attachments";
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
async function turn(file?:string,files:string[]=[]) {
  const sent:string[]=[];
  const llm:ChatLlm={name:"demo",model:"demo",async chat(messages) {
    sent.push(JSON.stringify(messages));
    if(sent.length>1) return {content:"Check the preview.",toolCalls:[]};
    return {content:null,toolCalls:[{id:"a",type:"function",function:{name:file?"read_attachment":"do_action",
      arguments:JSON.stringify(file?{purpose:"preview_students"}:{action:"undo",values:{}})}}]};
  }};
  const r=await runTurn({db,scope,ip:"",now:new Date(),attachments:file?[file]:[],llm},file?"Import the attached student list.":"Undo the import.");
  expect(sent.join("")).not.toMatch(/Import Ishita|97123456|Sample Guardian/);
  for(const card of r.cards) if(card.type==="file") files.push(card.href);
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
  await undo();
});
it("offers partial import, produces the omitted rows as Excel and undoes only accepted rows",async()=>{
  const file=await upload([["Name","Phone","Batch"],["Import One","","Missing"],["Import Two","9712345678","New group"],
    ["Import Two","9712345678","New group"],["Import Three","9712345679 / 9712345680","New group"]]);
  const files:string[]=[];
  const card=await turn(file,files);
  for(const issue of ["1 correct","leave out 3","Row 2","mobile","Unknown","Row 4","Same student","Two numbers","attach again"])
    expect(JSON.stringify(card.preview)).toContain(issue);
  expect(await pupils()).toHaveLength(0);
  const grid=await correctionGrid(files), table=grid.slice(3);
  expect(table.map(r=>r[0])).toEqual(["2","4","5"]);
  expect(table[1].at(-1)).toContain("Same student");
  expect(await confirmPending(db,scope,card.actionId)).toMatchObject({ok:true});
  expect(await pupils()).toMatchObject([{name:"Import Two"}]);
  expect(await members()).toHaveLength(1);
  await undo();
  // Keep the exported headings and reason column, repair the three source rows and attach again.
  table[0][2]="9712345677";
  table[0][3]="New group";
  table[2][2]="9712345679";
  const fixed=await turn(await upload(grid));
  expect(JSON.stringify(fixed.preview)).toContain("3 correct students, leave out 0");
  expect(await confirmPending(db,scope,fixed.actionId)).toMatchObject({ok:true});
  expect(await members()).toHaveLength(3);
  await undo();
});
async function correctionGrid(files:string[]) {
  expect(files).toHaveLength(1);
  const [row]=await db.select().from(agentWork).where(eq(agentWork.id,files[0].split("/").at(-1)!));
  const bytes=Buffer.from((row.data as {base64:string}).base64,"base64");
  const excel=await parseAttachment(new File([new Uint8Array(bytes)],"fix.xlsx"));
  const grid=excel.parts![0].grid!;
  expect(grid[2].at(-1)).toBe("Reason");
  return grid;
}
async function undo(){
  const back=await turn();
  expect(await confirmPending(db,scope,back.actionId)).toMatchObject({ok:true});
  expect(await pupils()).toHaveLength(0);
  expect(await members()).toHaveLength(0);
}
it("confirms exactly the 47 valid students once through the single attachment preview",async()=>{
  expect(toolByName("preview_attached_students")).toBeUndefined();
  const file=await upload([["Name","Mobile","Group"],...Array.from({length:47},(_,i)=>["Import A"+i,9780000000+i,"New group"]),
    ["Import Missing","","New group"],["Import A0",9780000000,"New group"],["Import Wrong",9760000000,"Unknown group"]]);
  const files:string[]=[];
  const preview=await turn(file,files);
  expect(JSON.stringify(preview.preview)).toContain("47 correct students, leave out 3");
  expect((await correctionGrid(files)).slice(3).map(row=>row[0])).toEqual(["49","50","51"]);
  expect(await members()).toHaveLength(0);
  expect(await confirmPending(db,scope,preview.actionId)).toMatchObject({ok:true});
  expect(await members()).toHaveLength(47);
  await undo();
});
it("shows ten bad rows and exports all 200, without offering an empty import",async()=>{
  const file=await upload([["Name","Mobile"],...Array.from({length:200},(_,i)=>["Import "+i,""])]);
  const files:string[]=[];
  const ctx={db,scope,now:new Date(),ip:"",attachments:[file],emit:(e:AgentEvent)=>{
    if(e.type==="card") files.push((e.card as {href:string}).href);
  }};
  const r=await toolByName("read_attachment")!.prepare(ctx,{purpose:"preview_students"});
  if(r.kind!=="clarify") throw Error("Expected corrections");
  expect(r.question).toContain("200 ×");
  expect(r.question.match(/Row \d+/g)).toHaveLength(10);
  expect((await correctionGrid(files)).slice(3)).toHaveLength(200);
  const teacher=makeScope((await loadAuthedUser(db,ids.teacherMath))!);
  await expect(toolByName("read_attachment")!.prepare({...ctx,scope:teacher},{purpose:"preview_students"})).rejects.toThrow();
  expect(await pupils()).toHaveLength(0);
});
it("proposes unique batch aliases once, checks spelling and preserves shared family numbers",async()=>{
  const [group]=await db.insert(batches).values({name:"SSC Morning",branchId:ids.geeta,programmeId:ids.progBank,capacity:3}).returning();
  const file=await upload([["Student","Mobile","Class"],["Rao, Import Meera","9.95631E+09","ssc morning 6-8"],
    ["Import Meera Raa","9956310000","SSC (M)"],["Import Akash","+91 99563 10000","SSC (M)"],["Import Jaya","9712110000","SSC (M)"]]);
  const card=await turn(file);
  const preview=JSON.stringify(card.preview);
  expect(preview.match(/SSC \(M\) → SSC Morning/g)).toHaveLength(1);
  for(const s of ["3 correct","leave out 1","spelling","siblings","rounded","ssc morning 6-8"]) expect(preview).toContain(s);
  expect(await confirmPending(db,scope,card.actionId)).toMatchObject({ok:true});
  expect(await pupils()).toContainEqual(expect.objectContaining({name:"Import Meera Rao",phone:"9956310000"}));
  expect(await db.select().from(enrolments).where(eq(enrolments.batchId,group.id))).toHaveLength(3);
  await undo();
});
it("uses the same preview and Undo for CSV, Word tables and photographed lists",async()=>{
  const xml="<w:document><w:tbl>"+[["Name","Phone"],["Import Dana","9712356000"]].map(row=>
    "<w:tr>"+row.map(cell=>"<w:tc><w:p><w:r><w:t>"+cell+"</w:t></w:r></w:p></w:tc>").join("")+"</w:tr>").join("")+"</w:tbl></w:document>";
  const inputs=[new File(["Name,Phone\nImport Dana,9712356000"],"list.csv"),
    new File([new Uint8Array(zipSync({"word/document.xml":strToU8(xml)}))],"list.docx"),await documents.photo()];
  vi.stubEnv("AI_BASE_URL","http://127.0.0.1:20128/v1").stubEnv("AI_API_KEY","test").stubEnv("AI_MODEL","demo");
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({choices:[{message:{content:"| Name | Mobile |\n| --- | --- |\n| Import Dana | 9712356000 |"}}]})));
  try {
    for(const input of inputs) {
      const file=await saveAttachment(db,scope,input);
      const card=await turn(file.id);
      if(file.kind==="image") expect(JSON.stringify(card.preview)).toContain("Compare each row");
      expect(await confirmPending(db,scope,card.actionId)).toMatchObject({ok:true});
      expect(await pupils()).toMatchObject([{name:"Import Dana"}]);
      await undo();
    }
  } finally {vi.unstubAllEnvs(); vi.unstubAllGlobals();}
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
