import { beforeAll, expect, it } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { groups, owner, desk } from "@/db/exam-config";
import { seedExam } from "@/db/seed-exam";
import { addDays, todayIST } from "@/lib/money";
import { execRows } from "@/server/attendance";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { ensureOccurrences } from "@/server/occurrences";
import { confirmPending, createPending } from "@/server/ai/agent/pending";
import { toolByName, type ToolCtx } from "@/server/ai/agent/tools";
import "@/server/ai/agent/actions";

let db:DB, a:ToolCtx, b:ToolCtx;
const now=new Date(), today=todayIST(now);
const query=async<T>(q:SQL)=>execRows<T>(await db.execute(q));
async function count(q:SQL){return Number((await query<{n:number}>(q))[0].n);}
beforeAll(async()=>{
  db=await createTestDb(false);
  await seedExam(db);
  const as=async(id:string)=>({db,now,scope:makeScope((await loadAuthedUser(db,id))!),ip:""});
  a=await as(owner.id);
  b=await as(desk.id);
});
async function preview(ctx:ToolCtx,action:string,values:object,when=now){
  const tool=toolByName("do_action")!;
  const r=await tool.prepare(ctx,tool.schema.parse({action,values}));
  if(r.kind!=="preview") throw Error(JSON.stringify(r));
  return createPending(db,ctx.scope,"do_action",r.payload,r.preview,when);
}
const history=()=>count(sql`select count(*) n from audit_log where action='ai.confirm'`);
async function save(card:Awaited<ReturnType<typeof preview>>,n:number){
  const before=await history();
  expect(card.preview.lines).toHaveLength(n);
  expect(await confirmPending(db,a.scope,card.actionId)).toMatchObject({ok:true});
  expect(await confirmPending(db,a.scope,card.actionId)).toMatchObject({ok:true,replayed:true});
  expect(await history()).toBe(before+1);
}
it("rolls back a full destination, then moves exactly twelve learners together and undoes them",async()=>{
  const from=groups[0].id,to=groups[8].id;
  const original=()=>query<{student:string;batch:string}>(sql`select student_id student,batch_id batch,joined_on,total_fee_paise
    from enrolments where batch_id in (${from},${to}) and status='active' order by student_id`);
  const rows=await original(), student=rows.filter(r=>r.batch===from).slice(0,12).map(r=>r.student);
  const move=()=>preview(a,"move_batch",{student,from,to});
  const all=await preview({...a,userText:"sabko shift karo"},"move_batch",{student:"ALL",from,to});
  expect(all.preview.title).toBe("Move "+rows.filter(r=>r.batch===from).length+" students");
  const capacity=rows.filter(r=>r.batch===to).length;
  await db.execute(sql`update batches set capacity=${capacity+11} where id=${to}`);
  const before=await history();
  expect(await confirmPending(db,a.scope,(await move()).actionId)).toMatchObject({ok:false,error:expect.stringMatching(/full/)});
  expect(await history()).toBe(before);
  expect(await original()).toEqual(rows);
  await db.execute(sql`update batches set capacity=${capacity+12} where id=${to}`);
  await save(await move(),12);
  expect((await original()).filter(r=>student.includes(r.student)&&r.batch===to)).toHaveLength(12);
  await save(await preview(a,"undo",{}),12);
  expect(await original()).toEqual(rows);
});
it("charges only overdue accounts, rejects a competing fee preview and reverses the complete schedule",async()=>{
  const snapshot=()=>query<{id:string;total:number;overdue:boolean}>(sql`select e.id,e.total_fee_paise total,e.base_fee_paise,e.gst_paise,
    (select json_agg(array[seq::text,due_on::text,amount_paise::text] order by seq) from fee_instalments where enrolment_id=e.id) schedule,
    coalesce((select sum(amount_paise) from fee_instalments where enrolment_id=e.id and due_on<${today}),0)>
    coalesce((select sum(amount_paise) from payments where enrolment_id=e.id),0)-coalesce((select sum(amount_paise) from refunds where enrolment_id=e.id),0) overdue
    from enrolments e where status='active' order by e.id`);
  const initial=await snapshot(), n=initial.filter(r=>r.overdue).length;
  expect(n).toBeGreaterThan(0);
  const other=await preview(b,"late_fee",{amount:500});
  await save(await preview(a,"late_fee",{amount:500}),n);
  expect(await confirmPending(db,b.scope,other.actionId)).toMatchObject({ok:false,error:expect.stringMatching(/changed/)});
  const repeat=await preview(b,"late_fee",{amount:100});
  for(const line of repeat.preview.lines) expect(line.value).toMatch(/already charged .*500.* today/i);
  const charged=await snapshot();
  for(const [i,row] of initial.entries()) expect(charged[i].total).toBe(row.total+(row.overdue?50000:0));
  await save(await preview(a,"undo",{}),n);
  expect(await snapshot()).toEqual(initial);
  expect(JSON.stringify((await preview(a,"late_fee",{amount:100})).preview)).not.toMatch(/already charged/i);
});
it("cancels a Friday and issues cancellation and restoration notices per class",async()=>{
  const date=addDays(today,1+(11-new Date(today).getUTCDay())%7);
  await ensureOccurrences(db,{from:date,to:date});
  const open=()=>count(sql`select count(*) n from timetable_occurrences where date=${date} and status in ('scheduled','extra')`);
  const notices=(kind:string)=>count(sql`select count(*) n from notification_events where kind=${kind}`);
  const n=await open(), cancelled=await notices("class_cancelled"), restored=await notices("class_restored");
  expect(n).toBeGreaterThan(1);
  await save(await preview(a,"cancel_classes",{date,reason:"weather"}),n);
  expect(await open()).toBe(0);
  expect(await notices("class_cancelled")).toBe(cancelled+n);
  await save(await preview(a,"undo",{}),n);
  expect(await open()).toBe(n);
  expect(await notices("class_restored")).toBe(restored+n);
});
it("rejects a one-hour-old preview and names the changed record when two people confirm together",async()=>{
  const student="Aditi Tiwari";
  const edit=(actor:ToolCtx,school:string,date?:Date)=>preview(actor,"edit_student",{student,changes:{school}},date);
  const old=await edit(a,"Old School",new Date(Date.now()-3600000));
  expect(await confirmPending(db,a.scope,old.actionId)).toMatchObject({ok:false,error:expect.stringMatching(/expired/)});
  const x=await edit(a,"North Academy"),y=await edit(b,"South Academy"),before=await history();
  const results=await Promise.all([confirmPending(db,a.scope,x.actionId),confirmPending(db,b.scope,y.actionId)]);
  expect(results.filter(r=>r.ok)).toHaveLength(1);
  expect(results.find(r=>!r.ok)).toMatchObject({error:expect.stringContaining(student),refreshed:expect.anything()});
  expect(await history()).toBe(before+1);
  const [row]=await query<{school:string}>(sql`select school from students where name=${student}`);
  expect(row.school).toBe(results[0].ok?"North Academy":"South Academy");
});
