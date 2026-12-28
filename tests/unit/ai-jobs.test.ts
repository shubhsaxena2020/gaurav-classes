import { measureGaps } from "./ai-measure";
import { beforeAll, expect, it } from "vitest";
import { eq, sql, type SQL } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import * as s from "@/db/schema";
import { todayIST, addDays } from "@/lib/money";
import { makeScope, type Scope } from "@/server/scope";
import { loadAuthedUser } from "@/server/auth-core";
import { setSwitch } from "@/server/ai/service";
import { createLeaveRequest } from "@/server/requests";
import { addExtraClass } from "@/server/occurrences";
import { execRows, getSheet, saveSheet } from "@/server/attendance";
import { runTurn } from "@/server/ai/agent/loop";
import { chatLlmFromEnv, type ChatLlm } from "@/server/ai/agent/llm";
import { cancelPending, confirmPending, createPending } from "@/server/ai/agent/pending";
import { toolByName, toolsFor } from "@/server/ai/agent/tools";

const live = process.env.GC_JOBS_LIVE === "1";
const today = todayIST(), day = addDays(today,5), batch="Class 10 Morning", branch="Geeta Nagar";
const student="Aarav Demo Sharma", batchId=ids.batchGnMaths10;
let db: DB, owner:Scope, desk:Scope, parent:Scope, model:ChatLlm|null;
const account=async(id:string)=>makeScope((await loadAuthedUser(db,id))!);
beforeAll(async()=>{
  db=await createTestDb("multi");
  owner=await account(ids.owner);
  desk=await account(ids.adminGeeta);
  parent=await account(ids.parent);
  for (const b of [ids.geeta,ids.kalyanpur,ids.kakadeo]) await setSwitch(db,owner,b,"assistant",true);
  await addExtraClass(db,owner,{batchId,date:day,start:"05:00",end:"05:30",teacherId:ids.teacherMath,subject:"Maths",room:"Annex",reasonCode:"other"});
  await createLeaveRequest(db,{id:ids.student,name:"Demo Student",role:"student"},{from:day,to:day,kind:"leave",reason:"Trip"});
  if(live) {
    model=await chatLlmFromEnv();
    if(!model || model.name==="scripted") throw Error("Live model required");
  }
},150000);

function script(name:string,args:unknown):ChatLlm {
  let sent=false;
  return {name:"demo",model:"demo",async chat(){
    if(sent) return {content:"Check the preview.",toolCalls:[]};
    sent=true;
    return {content:null,toolCalls:[{id:"a",type:"function",function:{name,arguments:JSON.stringify(args)}}]};
  }};
}
const count=async (where:SQL)=> execRows<{n:number}>(await db.execute(sql`select count(*)::int n from ${where}`))[0].n;
const action=(action:string,values:unknown)=>({action,values});
type Job = [string,unknown,SQL,boolean?,string?];
const jobs:Job[]=[
  ["Admit walk-in Mira Dey, phone 9123401234, into Class 10 Morning at Geeta Nagar.",
    action("add_student",{name:"Mira Dey",phone:"9123401234",batch,branch}),sql`students s join enrolments e on e.student_id=s.id where s.phone='9123401234' and e.batch_id=${batchId}`],
  ["Record a part payment of 125 rupees in cash from Aarav Demo Sharma for Class 10 Morning today.",
    {student,batch,amountRupees:125,mode:"cash"},sql`payments where student_id=${ids.stuAarav} and amount_paise=12500 and mode='cash'`,false,"record_fee"],
  ["Move the Class 10 Morning class on "+day+" from 05:00–05:30 to 06:00–06:30 that same day. Reason other.",
    action("change_class",{batch,date:day,start:"05:00",action:"move",newStart:"06:00",newEnd:"06:30",reason:"other"}),sql`timetable_occurrences where batch_id=${batchId} and date=${day} and start_min=360 and end_min=390 and status not in ('cancelled','rescheduled')`,true],
  ["Mark Class 10 Morning present today except these three absent students: Aarav Demo Sharma, Diya Demo Verma and Demo Student.",
    {batch,absent:[student,"Diya Demo Verma","Demo Student"],allPresentExcept:true},sql`attendance_sheets sh where batch_id=${batchId} and sheet_date=${today} and (select count(*) from attendance_exceptions where sheet_id=sh.id and code='absent' and student_id in (${ids.stuAarav},${ids.stuDiya},${ids.stuDemo}))=3 and (select count(*) from attendance_exceptions where sheet_id=sh.id)=3`,false,"mark_attendance"],
  ["Enter marks for today's offline test called Algebra in Class 10 Morning. Aarav Demo Sharma scored 17 out of 20.",
    action("enter_marks",{batch,student,test:"Algebra",score:17,maximum:20}),sql`offline_marks where student_id=${ids.stuAarav} and score=1700 and maximum=2000 and batch_id=${batchId} and test='Algebra'`],
  ["Approve Demo Student's leave request for "+day+".",
    action("decide_request",{request:"Demo Student leave",decision:"approve"}),sql`service_requests where student_id=${ids.stuDemo} and kind='leave' and from_date=${day} and status='approved'`],
  ["Post a notice only to Class 10 Morning. Title: Study hall. Message: Bring your geometry box.",
    {target:"batch",batch,title:"Study hall",body:"Bring your geometry box."},sql`announcements where batch_id=${batchId} and title='Study hall' and body like '%geometry box%'`,false,"post_notice"],
  ["Make and publish a test called Revision A from one existing bank question, any chapter, for Class 10 Morning on "+day+" from 14:00 to 15:00 IST, duration 20 minutes.",
    action("make_test",{batch,title:"Revision A",date:day,start:"14:00",end:"15:00",durationMin:20,count:1,publish:true}),sql`tests t where title='Revision A' and batch_id=${batchId} and status='published' and deleted_at is null and (select count(*) from test_questions where test_id=t.id)=1`,true],
  ["Add a centre expense at Geeta Nagar for stationery, 525 rupees spent today.",
    action("add_expense",{branch,purpose:"Stationery",amount:525}),sql`expenses where branch_id=${ids.geeta} and amount_paise=52500 and spent_on=${today}`],
  ["Change student Aarav Demo Sharma's phone number to 9123402345.",
    action("edit_student",{student,changes:{phone:"9123402345"}}),sql`students where id=${ids.stuAarav} and phone='9123402345'`,true],
  ["Add a course called Summer History",action("save_course",{name:"Summer History"}),sql`programmes where name='Summer History'`],
  ["Add Civics as a subject to Bank and SSC",action("add_subject",{course:"Bank and SSC",subject:"Civics"}),sql`subjects where name='Civics' and programme_id=${ids.progBank}`],
  ["Set capacity of Class 10 Morning to 43",action("save_batch",{batch,capacity:43}),sql`batches where id=${batchId} and capacity=43`],
  ["Add a key contact for Geeta Nagar, librarian Mira Rao 9123405555",action("add_contact",{branch,role:"Librarian",name:"Mira Rao",phone:"9123405555"}),sql`branch_key_contacts where phone='9123405555' and branch_id=${ids.geeta}`],
  ["Add Maths unit Triangle revision to Class 10 Morning by "+day,action("add_unit",{batch,subject:"Maths",title:"Triangle revision",targetDate:day}),sql`syllabus_units where batch_id=${batchId} and title='Triangle revision'`],
  ["Mark Triangle revision covered for Class 10 Morning",action("cover_unit",{batch,unit:"Triangle revision",covered:true}),sql`syllabus_units where batch_id=${batchId} and title='Triangle revision' and covered_at is not null`,true],
  ["Assign Maths homework Draw triangles for Class 10 Morning due "+day,{batch,subject:"Maths",title:"Draw triangles",dueOn:day},sql`homework where batch_id=${batchId} and title='Draw triangles'`,false,"create_homework"],
  ["Lock homework Draw triangles for Class 10 Morning",action("lock_homework",{batch,homework:"Draw triangles",locked:true}),sql`homework where batch_id=${batchId} and title='Draw triangles' and locked_at is not null`,true],
  ["Enrol Aarav Demo Sharma in Class 12 Science Evening",action("enrol_student",{student,batch:"Class 12 Science Evening"}),sql`enrolments where student_id=${ids.stuAarav} and batch_id=${ids.batchGnScience12} and status='active'`,true],
  ["Deactivate student Diya Demo Verma",action("student_active",{student:"Diya Demo Verma",active:false}),sql`students where id=${ids.stuDiya} and not active`,true],
  ["Admit walk-in Ishita Roy, phone 9123401235, into Class 10 Morning at Geeta Nagar.",
    {name:"Ishita Roy",phone:"9123401235",batch,branch},sql`students s join enrolments e on e.student_id=s.id where s.phone='9123401235' and e.batch_id=${batchId}`,false,"add_student"],
];

async function preview(scope:Scope,msg:string,llm:ChatLlm){
  const reply=await runTurn({db,scope,ip:"",now:new Date(),llm},msg);
  const cards=reply.cards.filter(c=>c.type==="preview");
  if(cards.length!==1) throw Error(JSON.stringify([reply.outcome,reply.text,reply.cards.map(c=>c.type==="choices"?c.question:c.type)]));
  return cards[0];
}
for (const [index,[msg,args,rows,undo,name="do_action"]] of jobs.entries()){
  if(live && index>=10) continue;
  it((index+1)+" "+msg,async()=>{
    const gaps=live ? measureGaps() : null;
    try {
      expect(await count(rows)).toBe(0);
      const card=await preview(owner,msg,model ?? script(name,args));
      if ((args as { action?: string }).action === "decide_request") expect(card.preview.title).toMatch(/^Approve request/);
      if(live && index===0) expect(["do_action","add_student"]).toContain(card.tool);
      else expect(card.tool).toBe(name);
      expect(JSON.stringify(card.preview.lines)).toMatch(/→|Balance before| to absent/);
      const [pending]=await db.select().from(s.aiPendingActions).where(eq(s.aiPendingActions.id,card.actionId));
      const clone=await createPending(db,owner,card.tool,pending.payload as Record<string,unknown>,card.preview);
      expect(await cancelPending(db,owner,clone.actionId)).toBe(true);
      expect(await confirmPending(db,owner,clone.actionId)).toMatchObject({ok:false,error:expect.stringMatching(/cancelled/i)});
      expect(await confirmPending(db,parent,card.actionId)).toMatchObject({ok:false,error:expect.any(String)});
      if(card.tool==="do_action") await expect(toolByName(card.tool)!.prepare({db,scope:parent,ip:"",userText:msg,now:new Date()},args)).rejects.toThrow(/permission/);
      else expect(toolsFor(parent.role).some(t=>t.name===card.tool)).toBe(false);
      expect(await count(rows)).toBe(0);
      expect(await confirmPending(db,owner,card.actionId)).toMatchObject({ok:true});
      expect(await count(rows)).toBe(1);
      if(index===4 || index===8){
        const tool=toolByName("query_data")!;
        const data=await tool.prepare({db,scope:desk,ip:"",now:new Date()},tool.schema.parse({dataset:index===4?"offline_marks":"expenses"}));
        expect(data).toMatchObject({kind:"answer",model:{sample:[expect.objectContaining(index===4?{score:17,maximum:20}:{amount:525})]}});
      }
      expect(await confirmPending(db,owner,card.actionId)).toMatchObject({ok:true,replayed:true});
      expect(await count(rows)).toBe(1);
      expect(await count(sql`audit_log where user_id=${owner.userId} and action='ai.confirm' and entity_id=${card.actionId}`)).toBe(1);
      if(undo){
        const back=await preview(owner,"Undo that",script("do_action",action("undo",{})));
        expect(await confirmPending(db,owner,back.actionId)).toMatchObject({ok:true});
        expect(await count(rows)).toBe(0);
        if(index===2) expect(await count(sql`timetable_occurrences where batch_id=${batchId} and date=${day} and start_min=300 and end_min=330 and status in ('scheduled','extra')`)).toBe(1);
        if(index===9) expect(await count(sql`students where id=${ids.stuAarav} and phone='9000001001'`)).toBe(1);
      }
    } finally { if(gaps) console.log(model?.model,index+1,gaps.stop()); }
  },120000);
}

if(!live) {
  it("keeps leave and medical when marking everyone else present, unless individually named",async()=>{
    const date=addDays(today,-2);
    await saveSheet(db,desk,batchId,date,{absentIds:[],lateIds:[],leaveIds:[ids.stuDemo],medicalIds:[ids.stuAarav]});
    const teacher=await account(ids.teacherMath);
    const card=await preview(teacher,"Mark Class 10 Morning present except Diya Demo Verma on "+date,
      script("mark_attendance",{batch,date,allPresentExcept:true,absent:["Diya Demo Verma"]}));
    const kept=card.preview.lines.find(l=>l.label==="Kept on approved leave");
    expect(kept?.value).toContain("Demo Student");
    expect(kept?.value).toContain(student);
    expect(await confirmPending(db,teacher,card.actionId)).toMatchObject({ok:true});
    const status=async()=>Object.fromEntries((await getSheet(db,teacher,batchId,date)).rows.map(r=>[r.studentId,r.status]));
    expect(await status()).toMatchObject({[ids.stuDemo]:"leave",[ids.stuAarav]:"medical",[ids.stuDiya]:"absent"});
    const explicit=await preview(teacher,"Mark Aarav Demo Sharma present in Class 10 Morning on "+date,
      script("mark_attendance",{batch,date,present:[student]}));
    expect(await confirmPending(db,teacher,explicit.actionId)).toMatchObject({ok:true});
    expect(await status()).toMatchObject({[ids.stuDemo]:"leave",[ids.stuAarav]:"present"});
  });
  const edit=(scope:Scope,school:string)=>preview(scope,"Change Aarav Demo Sharma's school to "+school,script("do_action",action("edit_student",{student,changes:{school}})));
  it("rejects an expired card, a competing edit and deletion before Confirm",async()=>{
    const a=await edit(owner,"North"), b=await edit(desk,"South");
    expect(await confirmPending(db,desk,b.actionId)).toMatchObject({ok:true});
    expect(await confirmPending(db,owner,a.actionId)).toMatchObject({ok:false,error:expect.stringMatching(/changed/i)});
    const stale=await edit(owner,"East");
    expect(await confirmPending(db,owner,stale.actionId,{now:new Date(Date.parse(stale.expiresAt)+1)})).toMatchObject({ok:false,error:expect.stringMatching(/expired/i)});
    const gone=await edit(owner,"West");
    await db.update(s.students).set({deletedAt:new Date()}).where(eq(s.students.id,ids.stuAarav));
    expect(await confirmPending(db,owner,gone.actionId)).toMatchObject({ok:false,error:expect.any(String)});
    expect(await count(sql`students where id=${ids.stuAarav} and school='South'`)).toBe(1);
  });
  it("does not overwrite a competing attendance edit",async()=>{
    await db.update(s.students).set({active:true}).where(eq(s.students.id,ids.stuDiya));
    const date=addDays(today,-3);
    const card=await preview(owner,"Mark Diya Demo Verma absent for Class 10 Morning on "+date,script("mark_attendance",{batch,date,absent:["Diya Demo Verma"]}));
    await saveSheet(db,desk,batchId,date,{absentIds:[],lateIds:[ids.stuDiya]});
    expect(await confirmPending(db,owner,card.actionId)).toMatchObject({ok:false,error:expect.stringMatching(/changed/i)});
  });
}
