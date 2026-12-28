import { beforeAll, expect, it } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { createTestDb } from "@/db";
import { groups, owner, teachers } from "@/db/exam-config";
import { seedExam } from "@/db/seed-exam";
import { addDays, todayIST } from "@/lib/money";
import { execRows } from "@/server/attendance";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { toolByName, type ToolCtx } from "@/server/ai/agent/tools";
import { refreshReport } from "@/server/ai/agent/reports";
import { WorkResults, type Cell } from "@/server/ai/agent/work";
import "@/server/ai/agent/data";

const cases: [string,string,number[]][] = [
  ["Who might leave across the centre?", "retention", []],
  ["Who should I call in SSC CGL Morning?", "retention", [0]],
  ["Who is missing lessons in the evening batches?", "retention", [8,9]],
  ["Who needs help before the exam?", "exam_support", []],
  ["Who needs extra practice for Bank PO?", "exam_support", [1]],
  ["Who needs a revision session for NDA?", "exam_support", [7]],
  ["Which batch should get a second teacher?", "staffing", []],
  ["Where should the evening assistant go?", "staffing", [8,9]],
  ["Which morning group has less teaching cover?", "staffing", [0,1]],
  ["Is Bank Clerk Evening worth keeping?", "viability", [9]],
  ["Should we renew SSC CHSL Evening?", "viability", [8]],
  ["Which railway and police batches have spare capacity?", "viability", [2,3]],
  ["Compare turnout in SSC CGL and Bank PO", "batch_comparison", [0,1]],
  ["Which evening group has better attendance?", "batch_comparison", [8,9]],
  ["Compare NDA against UP Police", "batch_comparison", [7,2]],
  ["Compare Abhishek and Sana fairly", "teacher_comparison", [0,1]],
  ["Compare Kavita and Raghav by turnout", "teacher_comparison", [2,3]],
  ["How does attendance differ across teachers?", "teacher_comparison", []],
  ["Why did collections fall this month?", "collections", []],
  ["How did March compare with February at month end?", "collections", []],
];
type Row = Record<string, Cell>;
const key:Row[][]=[];
let ctx: ToolCtx;
const march = new Date("2026-03-31T11:00:00Z");
beforeAll(async()=>{
  const db=await createTestDb(false);
  await seedExam(db);
  ctx={db,scope:makeScope((await loadAuthedUser(db,owner.id))!),ip:"",now:new Date()};
  const end=todayIST(ctx.now), start=addDays(end,-29);
  const read=async(q:SQL)=>execRows<Row>(await db.execute(q));
  const lessons=await read(sql`select b.name batch, st.name student, count(*)::int lessons,
    count(*) filter(where x.code='absent')::int absent from attendance_sheets sh
    join batches b on b.id=sh.batch_id join enrolments e on e.batch_id=b.id and e.status='active' and e.joined_on<=sh.sheet_date
    join students st on st.id=e.student_id left join attendance_exceptions x on x.sheet_id=sh.id and x.student_id=st.id
    where sh.counts and sh.sheet_date between ${start} and ${end} group by b.name,st.id`);
  const exams=await read(sql`select b.name batch,s.name student,sum(a.score_hundredths)/100.0::float score,
    sum((select sum(q.marks) from test_questions q where q.test_id=t.id))/100.0::float maximum
    from attempts a join tests t on a.test_id=t.id join batches b on b.id=t.batch_id join students s on s.id=a.student_id
    where t.results_published_at is not null and t.ends_at<=${ctx.now.toISOString()} and a.submitted_at is not null
    and (t.ends_at at time zone 'Asia/Kolkata')::date between ${start} and ${end}
    group by b.name,s.id having sum(a.score_hundredths)*2 < sum((select sum(q.marks) from test_questions q where q.test_id=t.id))`);
  const batches=await read(sql`select b.name batch,b.capacity,count(*)::int enrolled,
    (select count(*)::int from batch_teachers bt where bt.batch_id=b.id) teachers,
    sum(e.total_fee_paise)/100.0::float billed,
    sum(coalesce((select sum(amount_paise) from payments where enrolment_id=e.id),0)
        - coalesce((select sum(amount_paise) from refunds where enrolment_id=e.id),0))/100.0::float paid
    from batches b join enrolments e on e.batch_id=b.id and e.status='active' where b.active group by b.id`);
  const taught=await read(sql`select u.name teacher, sum(s.roster_size)::int lessons,
    sum((select count(*) from attendance_exceptions x where x.sheet_id=s.id and x.code='absent'))::int absent
    from timetable_occurrences o join users u on u.id=o.teacher_id join attendance_sheets s on s.occurrence_id=o.id
    where s.counts and o.date between ${start} and ${end} group by u.id`);
  for(const [i,[,topic,ids]] of cases.entries()){
    const names=ids.map(j=>groups[j].name);
    const included=(r:Row)=>!ids.length || names.includes(String(r.batch));
    if(topic==="retention") key.push(lessons.filter(included).filter(r=>Number(r.lessons)>=3 && Number(r.absent)*4>Number(r.lessons)));
    if(topic==="exam_support") key.push(exams.filter(included));
    if(topic==="staffing") key.push(batches.filter(included).map(({batch,enrolled,teachers})=>({batch,enrolled,teachers})));
    if(topic==="viability") key.push(batches.filter(included).map(({batch,enrolled,billed,paid,capacity})=>({batch,enrolled,billed,paid,capacity})));
    if(topic==="batch_comparison") key.push(names.map(batch=>{
      const rows=lessons.filter(r=>r.batch===batch);
      return {batch,lessons:rows.reduce((n,r)=>n+Number(r.lessons),0),absent:rows.reduce((n,r)=>n+Number(r.absent),0)};
    }));
    if(topic==="teacher_comparison") key.push(teachers.filter((_,j)=>!ids.length||ids.includes(j)).map(t=>
      taught.find(r=>r.teacher===t.name)??{teacher:t.name,lessons:0,absent:0}));
    if(topic==="collections"){
      const date=i===19?todayIST(march):end;
      key.push(await read(sql`with bounds as (select date_trunc('month',${date}::date)::date d,
        least(extract(day from ${date}::date),extract(day from date_trunc('month',${date}::date)-interval '1 day'))::int days),
        periods as (select d,days from bounds union all select (d-interval '1 month')::date,days from bounds)
        select d::text as start,(d+days-1)::text as "end",
        (select coalesce(sum(amount_paise),0)/100.0::float from payments where received_on between d and d+days-1) received,
        (select coalesce(sum(amount_paise),0)/100.0::float from refunds where refunded_on between d and d+days-1) refunded from periods`));
    }
  }
  expect(key).toHaveLength(20);
});

for(const [i,[question,topic,ids]] of cases.entries()) it(question,async()=>{
  const results=new WorkResults(), tool=toolByName("insights")!;
  const filter=!ids.length ? {} : topic==="teacher_comparison" ? {teachers:ids.map(j=>teachers[j].name)} : {batches:ids.map(j=>groups[j].name)};
  const response=await tool.prepare({...ctx,results,now:i===19?march:ctx.now},tool.schema.parse({topic,...filter}));
  if(response.kind!=="answer" || response.card?.type!=="report") throw Error("No advice");
  const result=results.all()[0];
  expect(response.model).toMatchObject({rule:expect.any(String),confidence:expect.any(String),next_step:expect.any(String),records:expect.any(String)});
  if (i===12) {
    const chart=await toolByName("make_chart")!.prepare({...ctx,results},{ref:result.ref,kind:"bar",label:"batch",values:["attendance"]});
    if(chart.kind!=="answer" || chart.card?.type!=="chart") throw Error("Missing attendance comparison");
    expect(await refreshReport(ctx,chart.card.source!)).toMatchObject({series:chart.card.series});
  }
  expect(result.rows).toHaveLength(key[i].length);
  for(const r of key[i]) expect(result.rows).toContainEqual(expect.objectContaining(r));
  for(const r of result.rows) {
    if("lessons" in r) expect(r.attendance).toBe(r.lessons?Math.round(1000*(Number(r.lessons)-Number(r.absent))/Number(r.lessons))/10:null);
    if(topic==="collections") expect(r.net).toBe(Number(r.received)-Number(r.refunded));
  }
});
it("keeps owner advice away from teachers",async()=>{
  const scope=makeScope((await loadAuthedUser(ctx.db,teachers[0].id))!);
  await expect(toolByName("insights")!.prepare({...ctx,scope},{topic:"collections"})).rejects.toThrow();
});
