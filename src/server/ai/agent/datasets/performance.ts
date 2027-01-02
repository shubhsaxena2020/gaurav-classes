import { addDays, formatDate, formatINR, todayIST } from "@/lib/money";
import { can } from "@/lib/permissions";
import { AuthzError, UserError } from "@/lib/errors";
import type { ToolCtx } from "../tools";
import type { ChartCard, ReportCard } from "../events";
import { WorkResults, type Column } from "../work";
import { resolveBatch } from "../resolve";
import { column, display, sum, type Row } from "./base";
import { attendance } from "./learning";
import { examRows, releasedScores } from "./scores";
import { records, balances, movements } from "./records";

export function matchedMonths(today:string) {
  const start=today.slice(0,8)+"01", last=addDays(start,-1);
  const days=Math.min(+today.slice(-2),+last.slice(-2));
  return [last.slice(0,8)+"01",start].map(from=>({from,to:addDays(from,days-1)}));
}
export async function batchFor(ctx:ToolCtx,names?:string[]) {
  if(!names) return;
  if(names.length!==1) throw new UserError("Choose one batch for this breakdown.");
  const found=await resolveBatch(ctx.db,ctx.scope,names[0]);
  if("clarify" in found) throw new UserError(found.question+" "+found.options.join(", "));
  if(!found.ok) throw new UserError(found.error);
  return found.value;
}
const total=(rows:Row[],key:string)=>rows.reduce((n,r)=>n+Number(r[key]),0);
const pct=(n:number,d:number)=>d ? Math.round(1000*n/d)/10 : null;

export async function performance(ctx:ToolCtx, name:string, scope:{teacherId:string;history:Row[];tests:Row[]}|{batchId:string}) {
  const periods=matchedMonths(todayIST(ctx.now)), teacher="teacherId" in scope;
  const range={from:periods[0].from,to:periods[1].to,...(teacher?{teacherId:scope.teacherId}:{batchIds:[scope.batchId]})};
  const finance=!teacher && can(ctx.scope.role,"fees.view");
  const [lessons,exams,cash]=await Promise.all([
    teacher?scope.history:attendance(ctx,range,undefined,true),
    teacher?releasedScores(ctx,scope.tests,range):examRows(ctx,range,undefined,false,true).then(r=>r.marks),
    finance?movements(ctx,undefined,range):[],
  ]);
  const rows=periods.map(({from,to})=>{
    const within=(r:Row)=>String(r.date)>=from && String(r.date)<=to;
    const d=lessons.filter(within), papers=exams.filter(within);
    const counted=total(d,teacher?"students":"classes"),absent=total(d,"absent");
    return {period:formatDate(from)+" to "+formatDate(to),attendance:pct(counted-absent,counted),absent,counted,
      marks:pct(total(papers,"score"),total(papers,"maximum")),attempts:teacher?total(papers,"attempts"):papers.length,
      ...(finance?{net:sum(cash.filter(within).map(p=>p.net),"rupees")}:{})};
  });
  const [before,current]=rows;
  const delta=(key:"attendance"|"marks")=>{
    const a=before[key],b=current[key];
    if(a==null || b==null) return "no comparison available";
    const change=Math.round((b-a)*10)/10;
    return !change?"unchanged":(change>0?"up ":"down ")+Math.abs(change)+" percentage points";
  };
  const change="Attendance "+delta("attendance")+". Released test scores "+delta("marks")+".";
  const next=!current.counted?"No counted lessons. Check the attendance register.":
    current.absent?"Review the register and follow up on "+current.absent+" missed lessons.":
    !current.attempts?"No released marks. Check which tests are ready to publish.":
    "Review the most missed questions across "+current.attempts+" submitted papers.";
  const chart:ChartCard={type:"chart",kind:"bar",title:name+" · Equal days of each month",unit:"percent",
    labels:rows.map(r=>r.period),asOf:ctx.now.toISOString(),series:[]};
  for(const key of ["attendance","marks"] as const) {
    if(rows.every(r=>r[key]!=null)) chart.series.push({name:key==="marks"?"Released test scores":"Attendance",values:rows.map(r=>r[key]!)});
  }
  const note="Same days in India. Attendance counts student lessons. Test scores use total marks earned over available marks on released tests.";
  return {rows,change,next,note,chart:chart.series.length?chart:undefined};
}

export async function batchReport(ctx:ToolCtx,names?:string[]) {
  if(!can(ctx.scope.role,"attendance.mark")) throw new AuthzError();
  const batch=await batchFor(ctx,names);
  if(!batch) throw new UserError("Which batch should I review?");
  const group=(await records.find(d=>d.name==="batches")!.load(ctx,{})).find(r=>r.batch_id===batch.id);
  if(!group) throw new AuthzError();
  const {rows,change,note,next,chart}=await performance(ctx,batch.name,{batchId:batch.id});
  const stats=[{label:"Enrolled",value:String(group.enrolled)},{label:"Capacity",value:group.capacity==null?"Not recorded":String(group.capacity)}];
  const columns:Column[]=[column("period"),column("attendance","percent"),column("absent","number"),column("counted","number"),
    {key:"marks",label:"Released test scores",type:"percent"},column("attempts","number")];
  if(can(ctx.scope.role,"fees.view")){
    columns.push(column("net","rupees"));
    const fees=await balances(ctx,undefined,undefined,batch.id);
    for(const key of ["overdue","balance"] as const)
      stats.push({label:column(key).label,value:formatINR(Math.round(100*sum(fees.map(r=>r.fee[key]),"rupees")))});
  }
  const title=batch.name+" · Batch report", source={tool:"insights",args:{topic:"batch_report",batches:[batch.id]}};
  const result=(ctx.results??=new WorkResults()).add({title,columns,rows,basis:note+" "+change+" "+next,source,asOf:ctx.now.toISOString()});
  const card:ReportCard={type:"report",title,stats,source,asOf:result.asOf,subtitle:note,sections:[
    {heading:"What changed",text:change,chart},
    {heading:"Monthly comparison",columns:columns.map(c=>c.label),rows:rows.map((r:Row)=>columns.map(c=>display(r[c.key],c.type)))},
    {heading:"Next step",text:next}]};
  return {kind:"answer" as const,card,model:{title,stats,rows,change,next,note,ref:result.ref,columns:columns.map(c=>c.key)}};
}
