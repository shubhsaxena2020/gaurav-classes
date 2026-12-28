import { can } from "@/lib/permissions";
import { addDays, formatINR, todayIST } from "@/lib/money";
import { AuthzError, UserError } from "@/lib/errors";
import type { ToolCtx } from "../tools";
import { WorkResults, type Column } from "../work";
import { display, type Row } from "./base";
import { batchFor, matchedMonths } from "./performance";
import { movements } from "./records";
import { attendance } from "./learning";
import { examRows } from "./scores";

export const whyTopics=["why_collections","why_attendance","why_marks"] as const;
export const weekdays=["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"] as const;
type Part={part:string;student_id?:string;before:number;current:number;change:number;lessons:number;other_lessons:number};
const rounded=(value:number)=>Math.round(value*100)/100;
const money=(n:number)=>formatINR(Math.round(n*100));
const rate=(absent:number,n:number)=>n ? (Math.round(1000*(n-absent)/n)/10)+"%" : "not recorded";

export async function explain(ctx:ToolCtx, topic:typeof whyTopics[number], options:{batches?:string[];split?:string;weekday?:string}) {
  const cash=topic==="why_collections", marks=topic==="why_marks";
  if(!can(ctx.scope.role,cash?"fees.view":marks?"tests.manage":"attendance.mark")) throw new AuthzError();
  const group=await batchFor(ctx,options.batches);
  const batchIds=group?[group.id]:undefined;
  const today=todayIST(ctx.now), parts=new Map<string,Part>();
  const split=options.split??(marks?"topic":"batch");
  const allowed=cash?["batch","person","mode","day"]:marks?["topic","batch","person"]:["batch","person"];
  if(!allowed.includes(split)) throw new UserError("Choose a breakdown by "+allowed.join(", ")+".");
  const part=(r:Row)=>{
    const label=split==="topic"?r.subject+" · "+r.topic:split==="day"?String(r.date).slice(-2):String(split==="person"?r.student:r[split]);
    const student_id=split==="person"?String(r.student_id):undefined;
    const key=student_id??String(r.batch_id && split==="batch"?r.batch_id:label);
    if(!parts.has(key)) parts.set(key,{part:label,student_id,before:0,current:0,change:0,lessons:0,other_lessons:0});
    return parts.get(key)!;
  };
  const sum=(key:"current"|"before"|"lessons"|"other_lessons")=>rounded([...parts.values()].reduce((n,r)=>n+r[key],0));
  let title:string,limits:string,basis:string,summary:string,lead:(r:Part)=>string;
  let labels:string[],keys=["before","current","change"];
  if(cash){
    const [old,now]=matchedMonths(today);
    const entries=await movements(ctx,undefined,{from:old.from,to:now.to,batchIds});
    for(const r of entries){
      if(r.date>old.to && r.date<now.from) continue;
      const p=part(r), k=r.date>=now.from?"current":"before";
      p[k]=rounded(p[k]+r.net);
      p.change=rounded(p.current-p.before);
    }
    const delta=rounded(sum("current")-sum("before"));
    title="Net collections by "+split;
    basis=old.from+" to "+old.to+" vs "+now.from+" to "+now.to+" in India. Refunds count on the refund date.";
    summary=money(sum("before"))+" to "+money(sum("current"))+". "+(delta===0?"No net change.":(delta>0?"Up ":"Down ")+money(Math.abs(delta))+".");
    lead=r=>r.part+" contributed "+money(r.change)+" to the change.";
    limits="Receipts cannot establish why a family paid later or earlier.";
    labels=["Last month","This month","Change"];
  }else if(marks){
    const from=addDays(today,-29);
    const exams=await examRows(ctx,{from,to:today,batchIds},undefined,true,true);
    for(const r of exams.parts){
      const p=part(r);
      p.before=rounded(p.before+Number(r.maximum));
      p.current=rounded(p.current+Number(r.score));
      p.change=rounded(p.before-p.current);
    }
    title="Marks lost by "+split;
    basis=from+" to "+today+". Released papers only. Loss includes skipped questions and penalties.";
    summary=sum("current")+" marks earned out of "+sum("before")+".";
    lead=r=>r.part+" accounts for "+r.change+" of "+rounded(sum("before")-sum("current"))+" marks lost.";
    limits="A larger topic can cost more marks. The scores cannot show why an answer was missed.";
    labels=["Available marks","Marks earned","Marks lost"];
  }else{
    const weekday=options.weekday;
    if(!weekday) throw new UserError("Which weekday should I compare with the other days?");
    const from=addDays(today,-27);
    const records=await attendance(ctx,{from,to:today,batchIds},undefined,split==="batch");
    for(const r of records){
      const p=part(r), focus=weekdays[(new Date(r.date).getUTCDay()+6)%7]===weekday;
      p[focus?"current":"before"]+=r.absent;
      p[focus?"lessons":"other_lessons"]+=r.classes;
    }
    const base=sum("other_lessons"), n=sum("lessons");
    if(!base || !n) throw new UserError("Not enough marked lessons to compare "+weekday+"s. Check the registers for both periods.");
    const expected=sum("before")/base;
    for(const p of parts.values()) p.change=rounded(p.current-p.lessons*expected);
    title=weekday+" attendance by "+split;
    basis=from+" to "+today+". Extra absences compare each group's missed lessons with the overall absence rate on other days.";
    summary=weekday+"s "+rate(sum("current"),n)+" vs "+rate(sum("before"),base)+" on other days.";
    lead=r=>r.part+" had "+Math.abs(r.change)+(r.change>=0?" more":" fewer")+" absences than expected across "+r.lessons+" lessons.";
    limits="Only marked registers count. Attendance cannot establish the reason for an absence.";
    labels=["Other days absent",weekday+" absent","Extra absences","Other lessons",weekday+" lessons"];
    keys.push("other_lessons","lessons");
  }
  const direction=cash && sum("current")<sum("before")?1:-1;
  const sorted=[...parts.values()].sort((a,b)=>direction*(a.change-b.change)||a.part.localeCompare(b.part));
  const finding=sorted.length?summary+" "+lead(sorted[0]):"No matching records. Check the dates and batch.";
  if(group) title=group.name+" · "+title;
  const columns:Column[]=[{key:"part",label:split==="day"?"Day of month":split==="person"?"Student":split[0].toUpperCase()+split.slice(1),type:"text"},
    ...keys.map((key,i):Column=>({key,label:labels[i],type:cash?"rupees":"number"}))];
  const rows:Row[]=sorted.map(r=>({...Object.fromEntries(columns.map(c=>[c.key,r[c.key as keyof Part]!])),...(r.student_id?{student_id:r.student_id}:{})}));
  const asOf=ctx.now.toISOString(),source={tool:"insights",args:{topic,split,weekday:options.weekday,batches:batchIds}};
  const result=(ctx.results??=new WorkResults()).add({title,columns,rows,basis,asOf,source});
  return {kind:"answer" as const,model:{title,ref:result.ref,basis,finding,limits,columns,examples:rows.slice(0,5).map(({student_id,...r})=>r)},
    card:{type:"report" as const,title,subtitle:basis,stats:[],asOf,source,sections:[
      {heading:"Largest contribution",text:finding},{heading:"Breakdown",columns:columns.map(c=>c.label),rows:rows.map(r=>columns.map(c=>display(r[c.key],c.type)))},
      {heading:"What the records cannot show",text:limits}]}};
}
