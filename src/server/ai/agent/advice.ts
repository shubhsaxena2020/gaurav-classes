import { can } from "@/lib/permissions";
import { AuthzError, UserError } from "@/lib/errors";
import { LOW_ATTENDANCE_PERCENT } from "@/lib/attendance-rules";
import { addDays, formatINR, todayIST } from "@/lib/money";
import { listBatches } from "../../academic";
import { column, display, sum, type Row } from "./datasets/base";
import { classHistory, staff } from "./datasets/teaching";
import { attendance } from "./datasets/learning";
import { examRows } from "./datasets/scores";
import { balances, movements } from "./datasets/records";
import { matchRank } from "./resolve";
import type { CellType } from "./work";
import type { Prepared, ToolCtx } from "./tools";

export const adviceTopics = ["retention","exam_support","collections","staffing","viability","teacher_comparison","batch_comparison"] as const;
type Topic = typeof adviceTopics[number];

function select<T extends {name:string; id:string}>(rows:T[], names?:string[]) {
  if (!names) return rows;
  const chosen = names.map(name => {
    const found = rows.filter(r => r.id === name || matchRank(name,r.name) === 3);
    if (found.length !== 1) throw new UserError("Choose one recorded name or ID for " + name + ".");
    return found[0];
  });
  return [...new Set(chosen)];
}
const percent = (n:number,d:number) => d ? Math.round(1000*n/d)/10 : null;
const money = (n:number) => formatINR(Math.round(n*100));
function turnout(lessons:number, absent:number) {
  return { lessons, absent, attendance:percent(lessons-absent,lessons) };
}

export async function advice(ctx:ToolCtx, topic:Topic, batches?:string[], teachers?:string[]):Promise<Prepared> {
  if (!can(ctx.scope.role,"fees.manage")) throw new AuthzError();
  const today=todayIST(ctx.now), from=addDays(today,-29), period=from+" to "+today;
  const source={tool:"insights",args:{topic,batches,teachers}}, asOf=ctx.now.toISOString();
  function answer(title:string, records:string, rule:string, confidence:string, next_step:string, fields:Record<string,CellType>, rows:Row[]):Prepared {
    const columns=Object.entries(fields).map(([k,t])=>column(k,t));
    const result=ctx.results?.add({title,columns,rows,source,asOf,basis:records+". "+rule});
    return {kind:"answer",model:{ref:result?.ref,finding:title,records,rule,confidence,next_step,columns,count:rows.length,examples:rows.slice(0,10)},
      card:{type:"report",title,subtitle:rule,asOf,source,stats:[],sections:[
        {heading:records,text:confidence,columns:columns.map(c=>c.label),rows:rows.map(r=>columns.map(c=>display(r[c.key],c.type)))},
        {heading:"Next step",text:next_step}]}};
  }
  if (teachers && topic!=="teacher_comparison" || batches && ["teacher_comparison","collections"].includes(topic))
    throw new UserError("Use teachers for teacher comparisons, batches for batch advice, or no filter for centre collections.");
  if (topic==="collections") {
    const start=today.slice(0,8)+"01", prevEnd=addDays(start,-1), previous=prevEnd.slice(0,8)+"01";
    const days=Math.min(Number(today.slice(-2)),Number(prevEnd.slice(-2)));
    const payments=await movements(ctx,undefined,{from:previous,to:today});
    const rows=[previous,start].map(start=>{
      const end=addDays(start,days-1), entries=payments.filter(p=>p.date>=start && p.date<=end);
      const total=(key:"received"|"refunded"|"net")=>sum(entries.map(p=>p[key]),"rupees");
      return {start,end,receipts:entries.filter(p=>p.kind==="payment").length,received:total("received"),refunded:total("refunded"),net:total("net")};
    });
    const [a,b]=rows, diff=b.net-a.net;
    const direction=diff===0?"were unchanged at":(diff>0?"rose by ":"fell by ")+money(Math.abs(diff))+" to";
    return answer("Net collections "+direction+" "+money(b.net),"Payment receipts and refunds by transaction date",
      "Compare the first "+days+" days of each month in India, less refunds in those days.",
      "Recorded change in receipts "+money(b.received-a.received)+", in refunds "+money(b.refunded-a.refunded)+". The ledger cannot explain why payments changed.",
      "Review the largest unpaid instalments due in these periods with the desk.",
      {start:"date",end:"date",receipts:"number",received:"rupees",refunded:"rupees",net:"rupees"},rows);
  }
  const metrics={lessons:"number",absent:"number",attendance:"percent"} as const;
  const rule="Divide attended or excused lessons by all counted lessons across students.";
  if (topic==="teacher_comparison") {
    const team=select((await staff(ctx)).filter(t=>t.role==="teacher" && t.status==="active"),teachers);
    const classes=(await classHistory(ctx)).filter(r=>r.date>=from && r.date<=today && r.students!=null);
    const rows=team.map(t=>{
      const taught=classes.filter(r=>r.teacher_id===t.id);
      return {teacher:t.name,classes:taught.length,...turnout(taught.reduce((n,r)=>n+Number(r.students),0),taught.reduce((n,r)=>n+Number(r.absent),0))};
    });
    return answer("Attendance in classes taught by "+rows.length+" teachers","Dated classes and counted attendance sheets · "+period,rule,
      "Only marked classes count, credited to the teacher who took them. Different groups and schedules limit conclusions about teaching quality.",
      "Compare similar time slots before changing assignments.",{teacher:"text",classes:"number",...metrics},rows);
  }
  const selected=select(await listBatches(ctx.db,ctx.scope),batches);
  const range={from,to:today,batchIds:selected.map(b=>b.id)};
  if (topic==="batch_comparison" || topic==="retention") {
    const list=await attendance(ctx,{...range,summary:true},undefined,topic==="batch_comparison");
    const records="Counted attendance sheets · "+period;
    if (topic==="batch_comparison") {
      const rows=selected.map(b=>{
        const r=list.find(r=>r.batch_id===b.id);
        return {batch:b.name,...turnout(r?.classes??0,r?.absent??0)};
      });
      return answer("Attendance across "+rows.length+" batches",records,rule,
        "Rates account for different class sizes. Missing sheets limit coverage.",
        "Check unmarked classes before following up on the lower rate.",{batch:"text",...metrics},rows);
    }
    const rows=list.filter(r=>r.classes>=3 && 100*(r.classes-r.absent)<LOW_ATTENDANCE_PERCENT*r.classes)
      .map(r=>({student:r.student,batch:r.batch,...turnout(r.classes,r.absent)})).sort((a,b)=>Number(a.attendance)-Number(b.attendance));
    return answer(rows.length+" enrolments below "+LOW_ATTENDANCE_PERCENT+"% attendance",records,
      "Flag below 75% over at least three lessons. Only unexcused absences reduce attendance.",
      "These are reasons to check in. Attendance cannot predict who will leave.",
      rows.length?"Ask "+rows[0].student+" privately about missed lessons.":"Review any unmarked registers first.",
      {student:"text",batch:"text",...metrics},rows);
  }
  if (topic==="exam_support") {
    const {marks}=await examRows(ctx,range,undefined,false,true);
    const rows=Array.from(Map.groupBy(marks,r=>r.student_id+"."+r.batch_id).values(),attempts=>{
      const score=attempts.reduce((n,r)=>n+Math.round(Number(r.score)*100),0)/100;
      const maximum=attempts.reduce((n,r)=>n+Math.round(Number(r.maximum)*100),0)/100;
      return {student:attempts[0].student,batch:attempts[0].batch,tests:attempts.length,score,maximum,percent:percent(score,maximum)};
    }).filter(r=>r.maximum>0 && r.score*2<r.maximum).sort((a,b)=>Number(a.percent)-Number(b.percent));
    return answer(rows.length+" enrolments below half marks","Released tests and submitted attempts · "+period,
      "Within each batch, divide marks earned by possible marks across submitted tests.",
      "A short test history is limited evidence. Missing attempts are excluded and exam outcomes are uncertain.",
      rows.length?"Review the missed questions with "+rows[0].student+" before the exam.":"Check for students without a submitted test.",
      {student:"text",batch:"text",tests:"number",score:"number",maximum:"number",percent:"percent"},rows);
  }
  if (topic==="staffing") {
    const rows=selected.map(b=>({batch:b.name,enrolled:b.enrolled,teachers:b.teachers.length,
      learners_per_teacher:b.teachers.length?Math.round(10*b.enrolled/b.teachers.length)/10:null}))
      .sort((a,b)=>(b.learners_per_teacher??(b.enrolled?Infinity:0))-(a.learners_per_teacher??(a.enrolled?Infinity:0)));
    const first=rows.find(r=>r.enrolled);
    return answer(first?first.batch+" has "+first.enrolled+" learners and "+first.teachers+" assigned teacher"+(first.teachers===1?"":"s"):"No active enrolments to assess",
      "Active enrolments and batch teaching assignments · "+today,"Review uncovered groups first, then learners per assigned teacher.",
      "Assignments show roster load. They do not show simultaneous cover or available hours.",
      first?"Check peak lesson headcounts in "+first.batch+" before adding cover.":"Check the intake list before allocating staff.",
      {batch:"text",enrolled:"number",teachers:"number",learners_per_teacher:"number"},rows);
  }
  const fees=await balances(ctx);
  const rows=selected.map(b=>{
    const accounts=fees.filter(r=>r.batchId===b.id);
    return {batch:b.name,enrolled:b.enrolled,capacity:b.capacity,occupancy:percent(b.enrolled,b.capacity),
      billed:sum(accounts.map(r=>r.fee.total),"rupees"),paid:sum(accounts.map(r=>r.fee.paid),"rupees")};
  });
  const first=rows[0];
  return answer(rows.length===1?first.batch+" has "+first.enrolled+" learners and "+money(first.paid)+" collected":"Seat use and receipts for "+rows.length+" batches",
    "Active enrolments, seats and fee ledgers · "+today,"Compare seats filled and payments less refunds on active accounts.",
    "Receipts are recorded. Profitability is uncertain without teaching and room costs.",
    "Compare expected remaining receipts with avoidable costs before deciding on another term.",
    {batch:"text",enrolled:"number",capacity:"number",occupancy:"percent",billed:"rupees",paid:"rupees"},rows);
}
