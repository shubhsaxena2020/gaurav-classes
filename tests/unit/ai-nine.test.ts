import { beforeAll, it, expect } from "vitest";
import { sql } from "drizzle-orm";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestDb } from "@/db";
import { seedExam } from "@/db/seed-exam";
import { groups, pilotAccounts } from "@/db/exam-config";
import { canAccessPath } from "@/lib/permissions";
import { addDays, todayIST } from "@/lib/money";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { execRows } from "@/server/attendance";
import { toolByName, type ToolCtx } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";
import { Workbook } from "exceljs";
import { xlsx } from "@/server/ai/agent/documents/sheets";
import { reportDocument } from "@/server/ai/agent/documents/report";
import "@/server/ai/agent/data";

const now=new Date(), today=todayIST(now), start=today.slice(0,8)+"01", prevEnd=addDays(start,-1);
const previous=prevEnd.slice(0,8)+"01", days=Math.min(+prevEnd.slice(-2),+today.slice(-2));
let owner:ToolCtx, teacher:ToolCtx, reception:ToolCtx, student:ToolCtx;
beforeAll(async()=>{
  const db=await createTestDb(false);
  await seedExam(db);
  [owner,reception,teacher,student]=await Promise.all(pilotAccounts.map(async a=>({
    db,scope:makeScope((await loadAuthedUser(db,a.id))!),now,ip:"",results:new WorkResults()
  })));
},180000);

async function run(ctx:ToolCtx,tool:string,args:object,userText=""){
  const t=toolByName(tool)!;
  return t.prepare({...ctx,userText},t.schema.parse(args));
}

const weekdays=["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
type Split={part:string;before:number;current:number};
type Case={question:string;args:Record<string,unknown>;rows:Split[]};
async function expected(){
  const {db}=owner;
  const cases:Case[]=[];
  for(const [split,b] of [["batch",-1],["mode",-1],["day",-1],["person",-1],["mode",0],["mode",9],["day",1],["person",2],["person",7]] as const){
    const batch=groups[b];
    const rows=execRows<Split>(await db.execute(sql`
      with cash as (
        select enrolment_id,received_on d,mode::text,amount_paise n from payments
        union all select enrolment_id,refunded_on,mode::text,-amount_paise from refunds
      )
      select case ${split}::text when 'batch' then b.name when 'mode' then c.mode when 'day' then to_char(c.d,'DD') else e.student_id::text end part,
        (coalesce(sum(n) filter(where d<${start}),0)/100.0)::float8 as before,
        (coalesce(sum(n) filter(where d>=${start}),0)/100.0)::float8 as current
      from cash c join enrolments e on e.id=c.enrolment_id join batches b on b.id=e.batch_id
      where d between ${previous} and ${today} and extract(day from d)<=${days}
      ${batch?sql`and b.id=${batch.id}`:sql``} group by 1`));
    cases.push({question:"What explains the change in collections by "+split+(batch?" for "+batch.name:"")+"?",args:{topic:"why_collections",split,batches:batch?[batch.name]:[]},rows});
  }
  for(let i=0;i<8;i++){
    const weekday=weekdays[i%7],split=i===7?"person":"batch";
    const rows=execRows<Split>(await db.execute(sql`
      select ${i===7?sql`e.student_id::text`:sql`b.name`} part,
        count(*) filter(where extract(isodow from s.sheet_date)<>${i%7+1} and x.code='absent')::int as before,
        count(*) filter(where extract(isodow from s.sheet_date)=${i%7+1} and x.code='absent')::int as current
      from attendance_sheets s join batches b on b.id=s.batch_id
      join enrolments e on e.batch_id=b.id and e.status='active' and e.joined_on<=s.sheet_date
      left join attendance_exceptions x on x.sheet_id=s.id and x.student_id=e.student_id
      where s.counts and s.sheet_date between ${addDays(today,-27)} and ${today} group by 1`));
    cases.push({question:"Why is attendance low on "+weekday+"s? Break it down by "+split+".",args:{topic:"why_attendance",weekday,split},rows});
  }
  for(const b of [0,1,2,3,4,7,8,9]){
    const batch=groups[b];
    const rows=execRows<Split>(await db.execute(sql`
      select q.subject_name||' · '||q.chapter part,(sum(q.marks)/100.0)::float8 as before,
        (sum(case when z.response is null then 0 when z.response=q.answer then q.marks else -q.negative end)/100.0)::float8 as current
      from tests t join attempts a on a.test_id=t.id and a.submitted_at is not null
      join test_questions q on q.test_id=t.id left join attempt_answers z on z.attempt_id=a.id and z.test_question_id=q.id
      where t.batch_id=${batch.id} and t.results_published_at is not null and (t.ends_at at time zone 'Asia/Kolkata')::date between ${addDays(today,-29)} and ${today}
      group by 1`));
    const name=b===0?"SSC Morning":batch.name;
    cases.push({question:"Which topic pulls "+name+" down?",args:{topic:"why_marks",batches:[name]},rows});
  }
  return cases;
}
it("matches every part of 25 explanations to independent SQL",async()=>{
  const cases=await expected();
  expect(cases).toHaveLength(25);
  if(process.env.GC_REVIEW_DIR) writeFileSync(join(process.env.GC_REVIEW_DIR,"ai-data-sql-9.json"),JSON.stringify(cases,null,2));
  for(const c of cases){
    const result=await run(owner,"insights",c.args,c.question);
    if(result.kind!=="answer") throw Error(c.question);
    const model=result.model as {ref:string;finding:string;limits:string};
    const rows=owner.results!.get(model.ref)!.rows;
    expect(model.limits).toMatch(/cannot/);
    const sort=(a:Split,b:Split)=>a.part.localeCompare(b.part);
    const actual=rows.map(r=>({part:String(r.student_id??r.part),before:Number(r.before),current:Number(r.current)}));
    expect(actual.sort(sort),c.question).toEqual(c.rows.sort(sort));
    if(rows.length) expect(model.finding).toContain(rows[0].part);
  }
},120000);

it.each(["Abhishek Verma","Bank Evening"])("uses the same monthly numbers on screen, chart and workbook for %s",async name=>{
  const person=name==="Abhishek Verma";
  const ctx={...owner,results:new WorkResults()};
  const res=person ? await run(ctx,"person_report",{name},"Give me a full report of "+name)
    :await run(ctx,"insights",{topic:"batch_report",batches:[name]},"How is Bank Evening doing?");
  if(res.kind!=="answer" || res.card?.type!=="report") throw Error(JSON.stringify(res));
  const card=res.card;
  const rows=ctx.results.all().find(t=>t.title.includes("Monthly comparison")||t.title.includes("Batch report"))!;
  const model=res.model as {rows?:unknown;highlights?:{monthly:{rows:unknown}}};
  expect(person?model.highlights!.monthly.rows:model.rows).toEqual(rows.rows);
  const chart=card.sections.find(s=>s.chart)!.chart!;
  expect(chart.series[0].values).toEqual(rows.rows.map(r=>r.attendance));
  if(person){
    const [counts]=execRows<{attempts:number;marks:number|null}>(await ctx.db.execute(sql`
      select count(*)::int attempts,round(100.0*sum(a.score_hundredths)/nullif(sum(m.maximum),0),1)::float8 marks
      from attempts a join tests t on t.id=a.test_id
      join (select test_id,sum(marks) maximum from test_questions group by test_id) m on m.test_id=t.id
      where a.submitted_at is not null and t.created_by=${pilotAccounts[2].id} and t.deleted_at is null
      and t.results_published_at is not null and t.ends_at<=${now.toISOString()}
      and (t.ends_at at time zone 'Asia/Kolkata')::date between ${start} and ${addDays(start,days-1)}`));
    expect(rows.rows[1]).toMatchObject(counts);
  }
  expect(card.sections.find(s=>s.heading==="Needs attention"||s.heading==="Next step")?.text).toMatch(/\d|No counted/);
  const doc=await reportDocument(ctx,card.source!,true);
  const table=doc.blocks.find(b=>b.type==="table" && b.columns[0].key==="period");
  if(table?.type!=="table") throw Error("Missing monthly comparison");
  expect(table.rows).toEqual(rows.rows.map(r=>rows.columns.map(c=>r[c.key])));
  const {bytes}=await xlsx(doc);
  if(process.env.GC_REVIEW_DIR) writeFileSync(join(process.env.GC_REVIEW_DIR,"ai-data-"+(person?"teacher":"bank")+"-9.xlsx"),bytes);
  const book=new Workbook();
  await book.xlsx.load(new Uint8Array(bytes).buffer);
  const cells=book.worksheets.flatMap(s=>s.getSheetValues().flat());
  for(const r of rows.rows) expect(cells).toContain(Number(r.attendance)/100);
},120000);

it("models three scenarios without affecting fees, enrolments or receipts",async()=>{
  async function state(){
    return execRows(await owner.db.execute(sql`select
      (select sum(total_fee_paise) from enrolments) agreed,(select sum(amount_paise) from payments) paid,
      (select sum(amount_paise) from refunds) refunded,(select count(*) from enrolments) enrolled,
      (select count(*) from students) learners,(select count(*) from ai_pending_actions) pending`));
  }
  const before=await state();
  const [expected]=execRows<{total:number;saving:number}>(await owner.db.execute(sql`
    select sum(balance)::float8/100 total,sum(round(balance*0.1))::float8/100 saving from (
      select e.total_fee_paise-coalesce((select sum(amount_paise) from payments p where p.enrolment_id=e.id),0)
        +coalesce((select sum(amount_paise) from refunds r where r.enrolment_id=e.id),0) balance
      from enrolments e where e.status='active') f where balance>0`));
  const cases=[
    ["If I give 10% off to all who owe?",{topic:"discount",percent:10},{discount:expected.saving,outstanding:expected.total}],
    ["If ten more join NDA?",{topic:"new_joiners",students:10,batches:["NDA"]},{additional_fees:150000}],
    ["What if everybody pays by the 5th?",{topic:"settle"},{additional_cash:expected.total,remaining:0}]
  ] as const;
  for(const [question,args,figures] of cases){
    expect(await run(owner,"insights",args,question)).toMatchObject({kind:"answer",model:{figures,assumptions:expect.any(String),record_changes:"None. Estimate only."}});
    await expect(run(teacher,"insights",args)).rejects.toThrow();
    expect(await state()).toEqual(before);
  }
  await expect(run(owner,"insights",{topic:"discount",percent:101})).rejects.toThrow();
  await expect(run(owner,"insights",{topic:"settle",by_date:addDays(today,-1)})).rejects.toThrow();
});

it("opens only today's permitted tasks in at most six lines, and has a one-line empty state",async()=>{
  for(const ctx of [owner,reception,teacher]){
    const links:string[]=[];
    const r=await run({...ctx,emit:e=>{if(e.type==="card") links.push((e.card as {href:string}).href);}},"insights",{topic:"morning"});
    if(r.kind!=="answer") throw Error();
    const {lines} = r.model as {lines:string[]};
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThanOrEqual(6);
    expect(lines).toHaveLength(links.length);
    expect(links.every(path=>canAccessPath(ctx.scope.role,path))).toBe(true);
    expect(new Set(links).size).toBe(links.length);
    if(ctx===teacher) expect(links).not.toContain("/fees/dues");
    if(process.env.GC_REVIEW_DIR) writeFileSync(join(process.env.GC_REVIEW_DIR,"ai-data-morning-"+ctx.scope.role+"-9.md"),lines.map((s,i)=>"- ["+s+"]("+links[i]+")").join("\n"));
  }
  const quiet={...teacher,now:new Date("2040-01-01"),scope:{...teacher.scope,branchIds:[],all:false}};
  expect(await run(quiet,"insights",{topic:"morning"})).toMatchObject({kind:"answer",model:{lines:["Nothing needs attention today."]}});
  await expect(run(student,"insights",{topic:"morning"})).rejects.toThrow();
});
