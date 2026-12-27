import { z } from "zod";
import { addDays, formatDate, formatINR, todayIST } from "@/lib/money";
import { LOW_ATTENDANCE_PERCENT } from "@/lib/attendance-rules";
import { datasetsFor } from "./data";
import { viewer } from "./datasets/family";
import { examRows } from "./datasets/scores";
import type { Row } from "./datasets/base";
import { defineTool, registerTool } from "./tools";

const topics = ["dues","attendance","risk","topics","batches","enquiries","homework"] as const;
const schema = z.strictObject({topic:z.enum(topics).optional(), period:z.enum(["today","this_month","month"]).optional()});
const total = (rows:Row[],key:string) => rows.reduce((sum,r)=>sum+Number(r[key]),0);
const by = (rows:Row[],key:string) => Map.groupBy(rows,r=>String(r[key] ?? "self"));
const percent = (part:number,whole:number) => Math.round(part*1000/whole)/10;
const rate = (rows:Row[]) => percent(total(rows,"classes")-total(rows,"absent"),total(rows,"classes"));
const cash = (value:number) => formatINR(Math.round(value*100));
const age = (today:string,date:string) => Math.round((Date.parse(today)-Date.parse(date))/86400000);

export function insightLines(data:Record<string,Row[]>, today:string, start:string, family:boolean) {
  const lines: {topic:string; detail:string; next:string}[] = [];
  const gaps:string[] = [];
  function add(topic:string,detail:string,next:string) {
    if (lines.filter(l=>l.topic===topic).length<5) lines.push({topic,detail,next});
  }
  const fees = data.fees?.filter(r=>Number(r.overdue)>0 && r.next_due).sort((a,b)=>String(a.next_due).localeCompare(String(b.next_due))) ?? [];
  if (data.dues) {
    for (const f of fees) add("Dues",[f.student,f.batch].filter(Boolean).join(" · ") + " has " + cash(Number(f.overdue)) +
      " overdue. Oldest unpaid instalment due " + formatDate(String(f.next_due)) + " (" + age(today,String(f.next_due)) + " days ago).",
      family ? "Show my fee statement" : "Show unpaid instalments for " + f.student);
  }
  const days = data.days ?? [];
  const current = days.filter(r=>String(r.date)>=start);
  if (data.trend) {
    let comparable = 0;
    for (const rows of by(days,"batch_id").values()) {
      const recent = rows.filter(r=>String(r.date)>=start), earlier = rows.filter(r=>String(r.date)<start);
      if ([recent,earlier].some(rs=>new Set(rs.map(r=>r.date)).size<3 || !total(rs,"classes"))) continue;
      comparable++;
      const now = rate(recent), prior = rate(earlier);
      if (now<prior) add("Attendance",rows[0].batch + " fell from " + prior + "% to " + now + "% over the last two " +
        (age(today,start)+1) + "-day periods.","Show absences for " + rows[0].batch);
    }
    if (!comparable) gaps.push("Attendance needs three recorded days in each period.");
  }
  if (data.risk) {
    const index = (rows:Row[])=>family ? new Map([["self",rows]]) : by(rows,"student_id");
    const attendance = index(current), scores = index((data.marks ?? []).filter(r=>Number(r.maximum)>0)), due = index(fees);
    let comparable=0;
    for(const id of new Set([...attendance.keys(),...scores.keys(),...due.keys()])) {
      const a=attendance.get(id) ?? [], m=scores.get(id) ?? [], f=due.get(id) ?? [];
      const reasons:string[]=[];
      const hasDays = total(a,"classes")>=3;
      const hasTests = m.length>=2;
      if (Number(hasDays)+Number(hasTests)+Number(!!f.length)<2) continue;
      comparable++;
      if (hasDays && rate(a)<LOW_ATTENDANCE_PERCENT) reasons.push(rate(a)+"% attendance below "+LOW_ATTENDANCE_PERCENT+"% in "+total(a,"classes")+" lessons");
      const mark = hasTests ? percent(total(m,"score"),total(m,"maximum")) : 0;
      if (hasTests && mark<50) reasons.push(mark+"% marks below 50% across "+m.length+" tests");
      if (f.length) reasons.push(cash(total(f,"overdue"))+" overdue since "+formatDate(String(f[0].next_due)));
      const name = family ? "Your selected learner" : String((a[0] ?? m[0] ?? f[0]).student);
      if (reasons.length>=2) add("Student follow-up",name+" · "+reasons.join(", ")+".",family?"Show my progress report":"Prepare a report for "+name);
    }
    if (!comparable) gaps.push(data.fees ? "Student follow-up needs two signals from attendance, test scores and overdue fees." : "Student follow-up needs three lessons and two tests.");
  }
  if (data.parts) {
    const groups = Map.groupBy(data.parts,r=>JSON.stringify([r.test_id,r.subject,r.topic]));
    let enough=0;
    for (const rows of groups.values()) {
      const max = total(rows,"maximum");
      if (!max || (!family && new Set(rows.map(r=>r.student_id)).size<3)) continue;
      enough++;
      const result = percent(total(rows,"score"),max), r = rows[0];
      if (result<50) add("Topics",r.test+" · "+r.subject+" · "+r.topic+" scored "+result+"% against a 50% review threshold.",
        family?"Show released results for "+r.test:"Show topic scores for "+r.test);
    }
    if (!enough) gaps.push(family?"No released topic marks for this period.":"Topic review needs marks from at least three students per test topic.");
  }
  for (const b of data.batches ?? []) if (b.status==="active" && (!Number(b.enrolled) || Number(b.enrolled)>=Number(b.capacity)))
    add("Capacity",b.batch+" has "+b.enrolled+" of "+b.capacity+" seats filled.","Show available batches for "+b.course);
  for (const r of data.enquiries ?? []) if (r.status==="pending" && !r.reviewed && String(r.date)<=today)
    add("Enquiries",r.name+" · no review recorded in "+age(today,String(r.date))+" days since "+formatDate(String(r.date))+".","Open the enquiry for "+r.name);
  if (data.homework) {
    if (!family) gaps.push("Teacher checks are not recorded. Completion is reported by students.");
    for (const h of data.homework) {
      const missing = family ? Number(h.status==="overdue") : Number(h.total)-Number(h.done);
      if (String(h.date)>=today || !missing) continue;
      add("Homework",[h.teacher,h.batch,h.homework].filter(Boolean).join(" · ")+" · "+missing+" of "+(family?1:h.total)+
        " still pending "+age(today,String(h.date))+" days after the due date.",family?"Show my pending homework":"Show pending submissions for "+h.homework);
    }
  }
  return {lines,gaps};
}

registerTool(defineTool({
  name:"insights",kind:"read",perm:"assistant.use",untrustedText:true,schema,
  description:"Only on request, show what needs attention today or this month. Never run on a greeting. Up to five examples per topic.",
  async prepare(ctx,q) {
    const {role}=ctx.scope, family=role==="student"||role==="parent";
    const catalogue = new Map(datasetsFor(role).map(d=>[d.name,d]));
    const today = todayIST(ctx.now), start = q.period && q.period!=="today" ? today.slice(0,8)+"01" : addDays(today,-6);
    const previous = addDays(start,-age(today,start)-1);
    const wants = (topic:typeof topics[number])=>!q.topic || q.topic===topic;
    const data:Record<string,Row[]> = {};
    const load = async (name:string,key=name,from?:string) => {
      const ds = catalogue.get(name);
      if (ds) data[key] = await ds.load(ctx,{from,to:today});
    };
    const risk = wants("risk"), trend = wants("attendance");
    await Promise.all([
      (wants("dues")||risk) && load("fees"),
      (risk||trend) && load("attendance","days",trend?previous:start),
      wants("batches") && load("batches"),
      wants("enquiries") && load("enquiries"),
      wants("homework") && load("homework"),
    ]);
    if (data.fees && wants("dues")) data.dues=[];
    if (data.days && trend) data.trend=[];
    if (risk && data.days) data.risk=[];
    if ((wants("topics") || risk) && catalogue.has(family?"results":"test_results")) {
      const topics = wants("topics") && catalogue.has("topics");
      const exam = await examRows(ctx,{from:start,to:today},family ? await viewer(ctx) : undefined,topics);
      data.marks=exam.marks;
      if (topics) data.parts=exam.parts;
    }
    if (!Object.keys(data).length) return {kind:"error",message:"This topic is not available for your role."};
    const {lines,gaps}=insightLines(data,today,start,family);
    const basis="Open items as of "+formatDate(today)+". Attendance and marks from "+formatDate(start)+". Up to five examples per topic.";
    const message = lines.length ? basis : "No matching alerts in the available records. " + basis;
    return {kind:"answer",model:{basis:message,lines,gaps},card:{type:"report",title:"Needs attention",subtitle:message,
      asOf:ctx.now.toISOString(),source:{tool:"insights",args:q},stats:[],sections:[
        ...Array.from(Map.groupBy(lines,l=>l.topic),([heading,items])=>({heading,columns:["Finding","Next step"],rows:items.map(l=>[l.detail,l.next])})),
        ...(gaps.length?[{heading:"Data limits",text:gaps.join(" ")}]:[]),
      ]}};
  },
}));
