import { addDays, todayIST } from "@/lib/money";
import { listSwitches, AI_FEATURES, recentCalls } from "../../service";
import { listAudit } from "../../../audit-queries";
import { questions, status as planStatus } from "@/lib/plan";
import { loadPlan } from "../../../plan";
import { listBranches } from "../../../branches";
import { listBulkChanges } from "../../../bulk";
import { familyContacts, staffContacts } from "../../../contacts";
import { nowMinIST } from "@/lib/dashboard-math";
import { attendanceOverview } from "../../../attendance";
import { pendingRequestCount } from "../../../requests";
import { listDrafts } from "../../mcq";
import { listSourceDocs } from "../../testgen/bank";
import { storeReport } from "../../../store-reports";
import { adminSummary, classesOn, unmarkedClasses } from "../../../dashboards";
import { familyDocuments, staffDocuments } from "../../../documents";
import { teacherFeedback, feedbackSummary } from "../../../feedback";
import { listImports } from "../../../imports";
import { listEvents, listInbox } from "../../../notifications";
import { deviceCount } from "../../../push";
import { loadAuthedUser } from "../../../auth-core";
import { sql } from "drizzle-orm";
import { execRows } from "../../../attendance";
import { listQuestions } from "../../../tests";
import { familyWins, staffWins } from "../../../wins";
import { dataset, pages, status } from "./base";
import { viewer } from "./family";
import type { ToolCtx } from "../tools";

const family = (ctx:ToolCtx) => ctx.scope.role==="student" || ctx.scope.role==="parent";

// Keep the page's audience and release rules. Do not return storage keys, audit details,
// private contact numbers, draft answers or individual feedback to the assistant.
export const sharedPages = [
  dataset("account","Your own account.","account.manage",{name:"text",role:"text"},async ({db,scope})=>{
    const user=await loadAuthedUser(db,scope.userId);
    return user ? [{name:user.name,role:user.role}] : [];
  }),
  dataset("alerts","Devices signed up for your alerts.","inbox.view",{devices:"number"},async ({db,scope})=>
    [{devices:await deviceCount(db,scope.userId)}]),
  dataset("inbox","Notices received by your login.","inbox.view",{title:"text",kind:"text",date:"date",status:"text"},
    async ({db,scope})=>(await pages(cursor=>listInbox(db,scope.userId,{cursor,size:100}))).map(n=>({
      title:n.title,kind:n.kind,date:todayIST(n.createdAt),status:n.read?"read":"unread"}))),
  dataset("office","Centre contact cards.","contacts.view",{branch:"text",address:"text",timings:"text",office_phone:"text",email:"text",whatsapp:"text"},
    async ctx=>{
      const list=family(ctx) ? await familyContacts(ctx.db,(await viewer(ctx)).branchId) : await staffContacts(ctx.db,ctx.scope);
      return list.map(c=>({branch:c.branchName,address:c.address,timings:c.timings||null,office_phone:c.officePhone||c.branchPhone||null,
        email:c.email||null,whatsapp:c.whatsapp||null}));
    }),
  dataset("wins","Results on the wins wall.","wins.view",{date:"date",student:"text",exam:"text",result:"text",branch:"text"},
    async ctx=>{
      const child=family(ctx) ? await viewer(ctx) : null;
      return (await pages(cursor=>child ? familyWins(ctx.db,child.branchId,cursor) : staffWins(ctx.db,ctx.scope,cursor)))
        .map(w=>({date:todayIST(w.createdAt),student:w.shownName,exam:w.exam,result:w.result,branch:w.branchName}));
    }),
  dataset("documents","Locker verification status.","documents.view",{date:"date",student:"text",category:"text",status:"text",bytes:"number"},
    async ctx=>{
      const list=family(ctx) ? await familyDocuments(ctx.db,await viewer(ctx)) : await pages(cursor=>staffDocuments(ctx.db,ctx.scope,{cursor}));
      return list.map(d=>({date:todayIST(d.createdAt),student:d.studentName,category:d.category,status:d.status,bytes:d.sizeBytes}));
    }),
];

export const staffPages = [
  dataset("dashboard","Active students, pending applications and requests, net collections in India.","dashboard.view",
    {students:"number",admissions:"number",requests:"number",receipts_today:"number",collected_today:"rupees",collected_this_month:"rupees"},
    async ({db,scope,now})=>{
      const a=await adminSummary(db,scope,todayIST(now));
      return [{students:a.students,admissions:a.admissions,requests:a.requests,receipts_today:a.todayFees.paymentCount,
        collected_today:a.todayFees.collectedPaise/100,collected_this_month:a.monthFees.collectedPaise/100}];
    }),
  dataset("registers","Attendance overview for the current month.","attendance.mark",
    {batch:"text",today:"text",sessions:"number",low_attendance:"number"},async ({db,scope,now})=>
      (await attendanceOverview(db,scope,todayIST(now))).map(r=>({batch:r.batch.name,today:r.markedToday?"marked":"unmarked",
        sessions:r.sessions,low_attendance:r.lowCount}))),
  dataset("teacher_dashboard","Today's teaching, outstanding registers and 30-day released feedback.","attendance.mark",
    {classes:"number",marked:"number",still_to_mark:"number",requests:"number",responses:"number",average_rating:"number"},
    async ({db,scope,now})=>{
      const today=todayIST(now);
      const live=(await classesOn(db,scope,today,40)).filter(c=>!["cancelled","rescheduled"].includes(c.status));
      const open=await unmarkedClasses(db,scope,{from:addDays(today,-7),to:today,today,nowMin:nowMinIST(now),limit:4});
      const rated=(await teacherFeedback(db,scope.userId,30)).filter(g=>g.average!==null);
      const responses=rated.reduce((a,g)=>a+g.count,0);
      return [{classes:live.length,marked:live.filter(c=>c.marked).length,still_to_mark:open.total,
        requests:await pendingRequestCount(db,scope),responses,
        average_rating:responses ? Math.round(10*rated.reduce((a,g)=>a+g.count*g.average!,0)/responses)/10 : null}];
    }),
  dataset("question_drafts","Latest 60 drafts for review.","tests.manage",
    {date:"date",batch:"text",subject:"text",chapter:"text",difficulty:"text",question:"text"},async ({db,scope})=>
      (await listDrafts(db,scope,{status:"draft"})).map(d=>({date:todayIST(d.createdAt),batch:d.batchName,subject:d.subjectName,
        chapter:d.chapter,difficulty:d.difficulty,question:d.body}))),
  dataset("paper_sources","Latest 200 sources in the paper generator.","tests.manage",
    {date:"date",title:"text",exam:"text",year:"number",subject:"text",status:"text",pages:"number",questions:"number"},async ({db,scope})=>
      (await listSourceDocs(db,scope)).map(d=>({date:todayIST(d.createdAt),title:d.title,exam:d.exam,year:d.year,subject:d.subjectName,
        status:d.status,pages:d.pageCount,questions:d.questions}))),
  dataset("shop_sales","Daily shop sales after reversals. Defaults to the last 30 days.","store.manage",
    {date:"date",bills:"number",sales:"rupees",reversed:"rupees",net_sales:"rupees"},async ({db,scope},range)=>
      (await storeReport(db,scope,{kind:"day",from:range.from,to:range.to})).rows.map(([day,bills,sales,reversed,net])=>({
        date:String(day),bills:Number(bills),sales:Number(sales),reversed:Number(reversed),net_sales:Number(net)}))),
  dataset("branches","Centre settings and staff counts.","branches.view",{branch:"text",code:"text",status:"text",staff_count:"number",receipt_prefix:"text"},
    async ({db,scope})=>(await listBranches(db,scope,{includeInactive:true})).map(b=>({branch:b.name,code:b.code,status:status(b.active),staff_count:b.staffCount,receipt_prefix:b.receiptPrefix}))),
  dataset("notifications","Sent notices and family counts.","notifications.view",
    {date:"date",title:"text",kind:"text",families:"number",pending:"number",seen:"number",sent:"number"},
    async ({db,scope})=>(await pages(cursor=>listEvents(db,scope,{cursor}))).map(n=>({date:todayIST(n.createdAt),title:n.title,kind:n.kind,
      families:n.families,pending:n.pending,seen:n.seen,sent:n.sent}))),
  dataset("question_bank","Question bank including difficulty and subject. First 1,000 questions.","tests.manage",
    {subject:"text",chapter:"text",type:"text",difficulty:"text",question:"text"},
    async ({db,scope})=>(await listQuestions(db,scope,{limit:1000})).map(q=>({subject:q.subjectName,chapter:q.chapter,type:q.type,difficulty:q.difficulty,question:q.body}))),
  dataset("feedback","Feedback page. Teachers see their own last 90 days. Office sees 30 days, grouped separately by teacher and batch.","feedback.view",
    {group:"text",name:"text",subject:"text",responses:"number",average_rating:"number",status:"text"},async ({db,scope})=>{
      if(scope.role==="teacher") return (await teacherFeedback(db,scope.userId,90)).map(r=>({group:"batch",name:r.batchName,
        subject:r.subject,responses:r.count,average_rating:r.average,status:r.held?"held":"released"}));
      const summary=await feedbackSummary(db,scope,30);
      return (["batches","teachers"] as const).flatMap(k=>summary[k].map(r=>({group:k==="batches"?"batch":"teacher",name:r.name,
        subject:null,responses:r.count,average_rating:r.average,status:"released"})));
    }),
  dataset("bulk_changes","Recent timetable changes.","schedule.bulk",{date:"date",branch:"text",kind:"text",status:"text",classes:"number",skipped:"number"},
    async ({db,scope})=>(await listBulkChanges(db,scope)).map(b=>({date:todayIST(b.createdAt),branch:b.branchName,kind:b.kind,status:b.status,classes:b.classCount,skipped:b.skippedCount}))),
  dataset("imports","Latest 15 imports.","imports.manage",{branch:"text",date:"date",kind:"text",status:"text",rows:"number",errors:"number",created:"number",updated:"number"},
    async ({db,scope})=>(await listImports(db,scope,15)).map(r=>({branch:r.branchName,date:todayIST(r.createdAt),kind:r.kind,status:r.status,
      rows:r.totalRows,errors:r.summaryT.error,created:r.resultT?.created??null,updated:r.resultT?.updated??null}))),
  dataset("audit","Latest 200 audit entries.","audit.view",{date:"date",action:"text",record:"text",name:"text"},
    async ({db,scope})=>(await listAudit(db,scope,{limit:200})).map(r=>({date:todayIST(r.createdAt),action:r.action,record:r.entity,name:r.userName}))),
  dataset("ai_settings","AI features by branch.","ai.manage",{branch:"text",feature:"text",status:"text"},
    async ({db,scope})=>(await listSwitches(db,scope)).flatMap(r=>AI_FEATURES.map(f=>({branch:r.branchName,feature:f.label,status:r.features[f.key]?"on":"off"})))),
  dataset("ai_calls","Latest 12 AI requests.","ai.manage",{branch:"text",date:"date",feature:"text",status:"text",milliseconds:"number"},
    async ({db,scope})=>(await recentCalls(db,scope,12)).map(r=>({branch:r.branchName,date:todayIST(r.createdAt),feature:r.feature,status:r.status,milliseconds:r.latencyMs}))),
  dataset("plan","Owner setup checklist. Saved status only, excluding unsaved drafts.","plan.manage",
    {question:"text",status:"text"},async ({db,scope})=>{
      const [centre]=await listBranches(db,scope);
      if(!centre) return [];
      const answers=await loadPlan(db,scope,centre.id);
      return questions.map(q=>({question:q.label,status:planStatus(q,answers.find(a=>a.question===q.id) ??
        {question:q.id,answer:q.banner??"",note:"",confirmed:false,later:false})}));
    }),
  dataset("system","Owner system overview.","system.view",{queued:"number",running:"number",done:"number",failed:"number",devices:"number",storage_bytes:"number"},
    async ({db})=>{
      return execRows<Record<string,number>>(await db.execute(sql`select
        count(*) filter(where status='queued')::int queued, count(*) filter(where status='running')::int running,
        count(*) filter(where status='done')::int done, count(*) filter(where status='failed')::int failed,
        (select count(*)::int from push_subscriptions) devices,pg_database_size(current_database())::float8 storage_bytes from jobs`));
    }),
];
