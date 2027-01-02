import { beforeAll, expect, it, afterAll } from "vitest";
import { join } from "node:path";
import { readdirSync, writeFileSync } from "node:fs";
import { createTestDb, type DB } from "@/db";
import { pilotAccounts } from "@/db/exam-config";
import { seedExam } from "@/db/seed-exam";
import { addDays, todayIST } from "@/lib/money";
import { canAccessPath } from "@/lib/permissions";
import { makeScope } from "@/server/scope";
import { loadAuthedUser } from "@/server/auth-core";
import { workableBatches, viewerContext } from "@/server/access";
import { listBranches } from "@/server/branches";
import { listBatches, listProgrammes } from "@/server/academic";
import { listStaff } from "@/server/staff";
import { listStudents, listEnrolments } from "@/server/students";
import { listRequests } from "@/server/admissions";
import { listApprovalQueue, listMyRequests } from "@/server/requests";
import { attendanceByStudent, attendanceOverviewPage, monthlyReport } from "@/server/attendance";
import { listPayments, listFeePlans, listCashCloses, duesSummary, overduePaiseFor } from "@/server/fees";
import { adminSummary, syllabusBySubject } from "@/server/dashboards";
import { attendanceReport, collectionsReport } from "@/server/reports";
import { feeView } from "@/server/family";
import { listTests, studentTests, resultsList, listQuestions, testResults } from "@/server/tests";
import { listSlots, WEEKDAYS, formatHm } from "@/server/timetable";
import { listBulkChanges } from "@/server/bulk";
import { listClosures } from "@/server/closures";
import { occurrencesForBatches } from "@/server/occurrences";
import { familyHomework, listStaffHomework } from "@/server/homework";
import { staffLibraries, studentLibraries } from "@/server/content";
import { sharedNotes, reviewQueue, myNotes } from "@/server/notes";
import { familyRemarks, listRemarks } from "@/server/remarks";
import { feedbackSummary, teacherFeedback } from "@/server/feedback";
import { noticeBoard, listStaffAnnouncements } from "@/server/announcements";
import { listEvents, listInbox } from "@/server/notifications";
import { familyContacts, staffContacts } from "@/server/contacts";
import { familyWins, staffWins } from "@/server/wins";
import { familyDocuments, staffDocuments } from "@/server/documents";
import { deviceCount } from "@/server/push";
import { listAudit } from "@/server/audit-queries";
import { listImports } from "@/server/imports";
import { listRooms } from "@/server/live-classes";
import { catalogue } from "@/server/store-products";
import { purchases } from "@/server/store-bills";
import { questions, status as planStatus } from "@/lib/plan";
import { loadPlan } from "@/server/plan";
import { familyScopeOf, studentStatement } from "@/server/ledger";
import { orderPage } from "@/server/store-orders";
import { recentBills, storeReport } from "@/server/store-reports";
import { systemOverview } from "@/server/system";
import { listDrafts } from "@/server/ai/mcq";
import { listSourceDocs } from "@/server/ai/testgen/bank";
import { AI_FEATURES, listSwitches, recentCalls } from "@/server/ai/service";
import { shelf } from "@/server/ai/agent/study";
import { toolsFor } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";
import { outstanding, teacherDay, requestCount, nowMinIST } from "@/components/dashboards/context";
import "@/server/ai/agent/data";
import "@/server/ai/agent/operations";
import { preferences } from "@/server/ai/agent/preferences";

let db:DB;
const now=new Date(),day=todayIST(now),month=day.slice(0,7),from=month+"-01";
const lines=["# Page and tool comparisons","","Sample logins. Each question is passed with its structured tool arguments. The comparison uses full server rows, including empty lists, against the page loader. Rows show the sample size. Detail routes test the listed fields only. Redirects share the destination page. Navigation checks cover links and instructions only.","",
  "|Role|Page|Item|Question|Result|Rows|","|---|---|---|---|---|---:|"];
const routes=readdirSync("src/app/(app)",{recursive:true,encoding:"utf8"}).map(p=>p.replaceAll("\\","/")).filter(p=>p.endsWith("/page.tsx")).map(p=>p.slice(0,-9));
beforeAll(async()=>{db=await createTestDb(false);await seedExam(db);},180000);
afterAll(()=>{
  if(process.env.GC_REVIEW_DIR) writeFileSync(join(process.env.GC_REVIEW_DIR,"ai-data-pages-8.md"),lines.join("\n"));
});
const sorted=(rows:unknown[][])=>rows.map(row=>JSON.stringify(row)).sort();
const active=(v:boolean)=>v?"active":"inactive";
const sum=(column:string)=>({fn:"sum",column});
const is=(column:string,value:string)=>({filters:[{column,op:"is",value}]});
it.each(pilotAccounts)("compares page questions for $label",async account=>{
  const user=(await loadAuthedUser(db,account.id))!,scope=makeScope(user),role=user.role;
  const child=await viewerContext(db,user),teacher=role==="teacher";
  const seen=new Set<string>();
  const recall=toolsFor(role).find(t=>t.name==="recall_preferences")!;
  const saved=await preferences(db,user.id);
  const prefs=await recall.prepare({db,scope,ip:"",now,userText:"What preferences have I saved?"},{});
  expect(prefs).toMatchObject({kind:"answer",model:{preferences:saved}});
  seen.add("assistant");
  lines.push("|"+account.label+"|/assistant|Saved preferences|What preferences have I saved?|same|"+saved.length+"|");
  if(role==="super_admin"){
    const link=toolsFor(role).find(t=>t.name==="open_page")!;
    for(const [page,question] of [["backup","Where can I download a backup and what does it include?"],["system/live","Where do I check my live setup?"]]){
      const r=await link.prepare({db,scope,ip:"",now,userText:question},link.schema.parse({page,only:true}));
      expect(r).toMatchObject({kind:"answer",card:{href:"/"+page},summary:expect.any(String)});
      seen.add(page);
      lines.push("|"+account.label+"|/"+page+"|Page link and instructions|"+question+"|same|1|");
    }
  }
  const tool=toolsFor(role).find(t=>t.name==="query_data")!;
  const check=async(paths:string,question:string,dataset:string,keys:string,page:unknown[][],args:object={})=>{
    const results=new WorkResults();
    const answer=await tool.prepare({db,scope,ip:"",now,userText:question,results},tool.schema.parse({dataset,...args}));
    if(answer.kind!=="answer") throw Error(JSON.stringify({dataset,answer}));
    const rows=results.all()[0].rows;
    const columns=keys.split(" ");
    expect(columns.every(k=>results.all()[0].columns.some(c=>c.key===k)),dataset+" columns").toBe(true);
    const actual=sorted(rows.map(r=>columns.map(k=>r[k]))), expected=sorted(page);
    const same=JSON.stringify(actual)===JSON.stringify(expected);
    for(const path of paths.split(" ")){
      if(path!=="home" && !canAccessPath(role,"/"+path)) continue;
      seen.add(path);
      lines.push("|"+[account.label,"/"+path,columns.map(k=>k.replace(/^sum_/,"").replaceAll("_"," ")).join(", "),question,same?"same":"different",page.length].join("|")+"|");
    }
    if(!same) console.log("DIFFERENT",role,dataset,keys,actual.length,expected.length,actual.find(a=>!expected.includes(a)),expected.find(e=>!actual.includes(e)));
    expect.soft(same,role+" "+dataset+" "+keys).toBe(true);
  };
  await check("account","Which account am I using?","account","name role",[[user.name,role]]);
  await check("inbox/alerts","How many of my devices have alerts on?","alerts","devices",[[await deviceCount(db,user.id)]]);
  await check("inbox","Which messages have I read?","inbox","title kind status",(await listInbox(db,user.id,{size:100})).rows.map(r=>[r.title,r.kind,r.read?"read":"unread"]));
  const cards=child?await familyContacts(db,child.branchId):await staffContacts(db,scope);
  await check("contacts centre","Where is the office, when is it open and how can I reach it?","office","branch address timings office_phone email whatsapp",
    cards.map(c=>[c.branchName,c.address,c.timings||null,c.officePhone||c.branchPhone||null,c.email||null,c.whatsapp||null]));
  const wins=child?await familyWins(db,child.branchId):await staffWins(db,scope);
  await check("wins","Which exam results are on our wins wall?","wins","student exam result",wins.rows.map(w=>[w.shownName,w.exam,w.result]));
  if(!teacher){
    const docs=child?await familyDocuments(db,child):(await staffDocuments(db,scope)).rows;
    await check("documents","Which documents are still waiting for verification?","documents","category student status bytes",docs.map(d=>[d.category,d.studentName,d.status,d.sizeBytes]));
    const shop=await catalogue(db,child?familyScopeOf(child,user.id):scope);
    await check(child?"shop":"products bills","What are the prices and stock levels?","products","product kind price mrp stock",shop.items.map(i=>[i.name,i.kind,i.price/100,i.mrp/100,i.stock]));
  }
  const batches=await workableBatches(db,scope);
  const ids=child?.batchIds??batches.map(b=>b.id);
  const week=addDays(day,6);
  const classes=await occurrencesForBatches(db,ids,day,week);
  await check("calendar calendar/week timetable "+(child?"home":teacher?"portal":"dashboard"),"When and where are the next seven days of classes?","classes","date batch subject start end status",
    classes.filter(c=>!teacher||c.teacherId===user.id).map(c=>[c.date,c.batchName,c.subject||null,formatHm(c.startMin),formatHm(c.endMin),c.status]),{from:day,to:week});
  if(role!=="parent"){
    const rooms=await listRooms(db,scope,role==="student",true);
    await check("classes classes/[id] live","Which live rooms can I see, and which have finished?","live_classes","subject batch status",
      rooms.filter(r=>!teacher||r.hostId===user.id).map(r=>[r.title,r.batch,r.endedAt?r.startedAt?"ended":"cancelled":r.startedAt?"live":"planned"]));
  }
  if(child){
    await check("home study","Whose account am I studying with?","identity","student",[[child.name]]);
    const statement=await studentStatement(db,familyScopeOf(child,user.id),child.studentId,day);
    await check("statement","How did each charge, discount, payment or refund change the balance?","statement","date batch kind description debit credit running_balance",
      statement!.lines.map(l=>[l.date,l.batchName,l.kind,l.label,l.debitPaise/100,l.creditPaise/100,l.balancePaise/100]));
    const view=await feeView(db,child,user.id,day);
    await check("home learn/fees parent/fees statement","What was the fee, what have we paid and what is overdue?","fees","batch total paid balance overdue",
      view.ledgers.map(l=>[l.batchName,l.totalFeePaise/100,l.netPaidPaise/100,l.balancePaise/100,overduePaiseFor(l.instalments)/100]));
    await check("learn/fees parent/fees statement","Which instalments are paid and what is left on each?","instalments","batch date amount paid balance status",
      view.ledgers.flatMap(l=>l.instalments.map(i=>[l.batchName,i.dueOn,i.amountPaise/100,i.paidPaise/100,(i.amountPaise-i.paidPaise)/100,i.status])));
    await check("statement statement/receipt/[id]","When were my payments made and by which method?","payments","date mode received",
      view.ledgers.flatMap(l=>l.payments.map(p=>[p.receivedOn,p.mode,p.amountPaise/100])),is("kind","payment"));
    const attend=await attendanceByStudent(db,child.studentId,month);
    const counts=["classes","present","absent","late","leave","medical"];
    await check("home learn learn/attendance parent/attendance progress","How many classes did I attend, miss or arrive late for this month?","attendance",
      counts.map(k=>"sum_"+k).join(" "),attend.map(r=>[r.classes,r.present,r.absent,r.late,r.leave,r.medical]),{group_by:["batch"],measures:counts.map(sum),period:"this_month"});
    await check("home progress learn/tests/[id] parent/results parent/results/[id]","What were my released scores and ranks?","results","test batch score maximum rank participants",
      (await resultsList(db,child,now)).map(r=>[r.title,r.batchName,r.score/100,r.max/100,r.rank,r.participants]));
    const hw=await familyHomework(db,child,day);
    await check("home homework","What is due, what is done and what can I still submit?","homework","title subject batch due_date status accepting",
      hw.map(h=>[h.title,h.subject,h.batchName,h.dueOn,h.done?"done":h.overdue?"overdue":"pending",h.closed?"closed":"open"]),{from:addDays(day,-60)});
    const req=await listMyRequests(db,user.id);
    await check("requests","What happened to my requests?","requests","kind status reason",req.rows.map(r=>[r.kind,r.status,r.reason]));
    const notices=[];
    for(const archive of [false,true]) notices.push(...(await noticeBoard(db,child,{userId:user.id,role:role==="student"?"student":"parent"},{archive})).rows);
    await check("notices","What did each notice say and have I read it?","notices","title body category seen",notices.map(n=>[n.title,n.body,n.category,n.read?"yes":"no"]));
    const orders=await purchases(db,child);
    await check("shop/orders shop/orders/[id]","How much were my shop orders and what is their status?","orders","order total status",orders.mine.map(o=>[o.number,o.total/100,o.status]));
    await check("shop/orders shop/orders/[id]","How much of each shop bill is still due?","bills","bill total paid balance",orders.issued.map(b=>[b.number,b.total/100,b.paid/100,(b.total-b.paid)/100]));
    if(role==="student"){
      await check("home learn/tests learn/tests/[id]","Which tests are open, when do they end and how long do I have?","tests","test batch date ends duration_minutes questions status",
        (await studentTests(db,child,now)).map(t=>[t.title,t.batchName,todayIST(t.startsAt),todayIST(t.endsAt),t.durationMin,t.questions,t.state]));
      const libs=await studentLibraries(db,user.id,child,child.batchIds,now);
      await check("learn learn/[batchId] learn/item/[id]","What materials can I study, and how much have I watched?","study_material","batch chapter subject type title seconds",
        libs.flatMap(l=>l.chapters.flatMap(c=>c.items.map(i=>[l.batch.name,c.title,c.subject,i.type,i.title,i.seconds]))));
      await check("learn/notes","What private notes did I upload?","private_notes","title batch",(await myNotes(db,child)).filter(n=>n.status==="private").map(n=>[n.title,n.batchName]));
      await check("learn/notes","Which notes did classmates share?","shared_notes","title batch author",(await sharedNotes(db,child)).map(n=>[n.title,n.batchName,n.by]));
      await check("study","What revision plans and practice sets have I saved?","study_plans","title item details",(await shelf(db,scope,child)).flatMap(p=>p.lines.map(l=>[p.title,l.label,l.value])));
    }else await check("progress","What feedback did the teacher write?","teacher_feedback","teacher comment",(await familyRemarks(db,child,"parent","all")).map(r=>[r.teacherName,r.body]));
  }else{
    const all=(await listBatches(db,scope,{includeInactive:true})).filter(b=>ids.includes(b.id));
    await check("batches batches/[id] batches/[id]/edit attendance portal tests/new tests/[id]/edit","How many students and seats are in each batch and who teaches it?","batches","batch course status enrolled capacity teachers",
      all.map(b=>[b.name,b.programmeName,active(b.active),b.enrolled,b.capacity,b.teachers.map(t=>t.name).join(", ")||null]));
    await check("attendance attendance/[batchId] portal","Which registers are marked today and how many students have low attendance?","registers","batch today sessions low_attendance",
      (await attendanceOverviewPage(db,scope,day)).rows.map(r=>[r.batch.name,r.markedToday?"marked":"unmarked",r.sessions,r.lowCount]));
    if(ids.length){
      const reg=await monthlyReport(db,scope,ids[0],month);
      await check("attendance/[batchId]/report progress/[studentId]","How many lessons did each learner miss in this batch this month?","attendance","student sum_classes sum_absent",
        reg.rows.map(r=>[r.name,r.total,r.absent]),{period:"this_month",...is("batch_id",ids[0]),group_by:["student"],measures:[sum("classes"),sum("absent")]});
    }
    const req=await listApprovalQueue(db,scope,{status:"all",size:100});
    await check("approvals approvals/[id]","Which requests were accepted, rejected or are still waiting?","requests","student kind status reason",req.rows.map(r=>[r.studentName,r.kind,r.status,r.reason]));
    await check("timetable","What repeats every week and at what times?","timetable","batch start end weekday",
      (await listSlots(db,scope)).filter(r=>!teacher||r.teacherId===user.id).map(r=>[r.batchName,formatHm(r.startMin),formatHm(r.endMin),WEEKDAYS[r.weekday-1]]));
    await check("timetable/closures calendar","What holidays are listed and when do they end?","closures","title date end status",
      (await listClosures(db,scope,{sinceDays:3650})).map(r=>[r.title,r.dateFrom,r.dateTo,r.status]));
    const hw=(await listStaffHomework(db,scope,{size:100,today:day})).rows;
    await check("homework","Which assignments are closed and how many students finished each?","homework","batch homework date done total accepting",
      hw.map(h=>[h.batchName,h.title,h.dueOn,h.done,h.total,h.closed?"closed":"open"]));
    const libs=await staffLibraries(db,batches,now);
    await check("content content/[batchId] learn/item/[id]","Which lessons are visible and how many students viewed them?","study_material","batch chapter title status views viewers",
      libs.flatMap(l=>l.chapters.flatMap(c=>c.items.map(i=>[l.batch.name,c.title,i.title,i.visibility,i.views,i.viewers]))));
    await check("syllabus syllabus/[id] portal","How many units have we covered per subject and batch?","syllabus","batch subject covered total",
      (await syllabusBySubject(db,ids)).map(r=>[r.batchName,r.subject,r.covered,r.total]));
    await check("notes","Which student notes are awaiting review or already shared?","note_reviews","title batch student status",(await reviewQueue(db,scope)).map(r=>[r.title,r.batchName,r.studentName,r.status]));
    await check("remarks progress/[studentId]","What did teachers write about students?","remarks","student teacher remark",(await listRemarks(db,scope,{size:100})).rows.map(r=>[r.studentName,r.teacherName,r.body]));
    const papers=await listTests(db,scope,now);
    await check("tests tests/[id] tests/[id]/edit tests/generator/[id] tests/generator/[id]/print","What is the status, duration, number of questions and submissions for each test?","tests","test batch status duration_minutes questions submitted in_progress results_status",
      papers.map(p=>[p.title,p.batchName,p.phase,p.durationMin,p.questions,p.submitted,p.inProgress,p.resultsPublished?"published":"held"]));
    const paper=papers.find(p=>p.submitted);
    if(paper){
      const result=await testResults(db,scope,paper.id,now);
      await check("tests/[id]/results progress/[studentId]","What marks and ranks did students get on this paper?","test_results","student score maximum rank",
        result.rows.map(r=>[r.name,r.score/100,result.max/100,r.rank]),is("test_id",paper.id));
    }
    await check("tests/bank tests/bank/[id]/edit tests/new","What questions are available by topic and difficulty?","question_bank","subject chapter type difficulty question",
      (await listQuestions(db,scope,{limit:1000})).map(r=>[r.subjectName,r.chapter,r.type,r.difficulty,r.body]));
    await check("tests/ai","Which draft questions are waiting for review?","question_drafts","batch subject question difficulty",
      (await listDrafts(db,scope,{status:"draft"})).map(r=>[r.batchName,r.subjectName,r.body,r.difficulty]));
    await check("tests/generator","Which source papers are ready and how many questions do they contain?","paper_sources","title status pages questions",
      (await listSourceDocs(db,scope)).map(r=>[r.title,r.status,r.pageCount,r.questions]));
    await check("announcements announcements/whatsapp","Which notices have we posted and for whom?","announcements","title body category target",
      (await listStaffAnnouncements(db,scope,{includeExpired:true,limit:500})).map(r=>[r.title,r.body,r.category,r.target]));
    await check("notifications notifications/[id] notifications/[id]/open","How many families have seen each message or are still waiting?","notifications","title families seen sent pending",
      (await listEvents(db,scope,{size:100})).rows.map(n=>[n.title,n.families,n.seen,n.sent,n.pending]));
    if(teacher){
      const shop=await catalogue(db,scope);
      await check("products","Which products are available and what do they cost?","products","product price",
        shop.items.filter(i=>i.active).map(i=>[i.name,i.price/100]));
      const c={scope,today:day,nowMin:nowMinIST(now)};
      const live=(await teacherDay(c,db)).filter(s=>!["cancelled","rescheduled"].includes(s.status));
      await check("portal","How many classes do I have today, what still needs marking and how many requests are waiting?","teacher_dashboard","classes marked still_to_mark requests",
        [[live.length,live.filter(s=>s.marked).length,(await outstanding(c,db)).total,await requestCount(c,db)]]);
      await check("feedback","What are my released ratings and how many responses did I receive?","feedback","name subject responses average_rating",
        (await teacherFeedback(db,user.id,90)).map(r=>[r.batchName,r.subject,r.count,r.average]));
    }else{
      const k=await adminSummary(db,scope,day);
      await check("dashboard brief","How many active students, pending admissions, requests and receipts are there?","dashboard","students admissions requests receipts_today",
        [[k.students,k.admissions,k.requests,k.todayFees.paymentCount]]);
      await check("dashboard fees reports","What have we collected today and this month after refunds?","dashboard","collected_today collected_this_month",
        [[(await collectionsReport(db,scope,{from:day,to:day})).totals.netPaise/100,(await collectionsReport(db,scope,{from,to:day})).totals.netPaise/100]]);
      await check("fees/ledger/[id] fees/collect students/[id]","What were the base fee, discount and tax on each enrolment?","fees","student batch base_fee discount tax total",
        (await listEnrolments(db,scope,{status:"active"})).map(e=>[e.studentName,e.batchName,e.baseFeePaise/100,e.discountPaise/100,e.gstPaise/100,e.totalFeePaise/100]));
      const dues=await duesSummary(db,scope,{today:day});
      await check("fees fees/dues dashboard reports","How much is unpaid and how much is past its due date?","fees","sum_balance sum_overdue",
        [[dues.balancePaise/100,dues.overduePaise/100]],{measures:[sum("balance"),sum("overdue")]});
      const att=await attendanceReport(db,scope,{month});
      await check("reports","What is the attendance percentage by batch this month?","batch_attendance","batch_id weighted_percent",
        att.batches.filter(b=>b.percent!==null).map(b=>[b.batchId,b.percent]),{period:"this_month",group_by:["batch_id"],measures:[{fn:"weighted",column:"percent"}]});
      await check("students students/[id] students/[id]/edit fees/collect","Which students are active, and how many batches is each enrolled in?","students","student class school status enrolled",
        (await listStudents(db,scope,{limit:1000,includeInactive:true})).map(s=>[s.name,s.className||null,s.school||null,active(s.active),s.activeEnrolments]));
      await check("students/[id] batches/[id]","Who joined each batch, on what date and what is their current status?","enrolments","student batch date status",
        (await listEnrolments(db,scope)).map(e=>[e.studentName,e.batchName,e.joinedOn,e.status]));
      await check("staff staff/[id]","Which staff are active?","staff","name status",(await listStaff(db,scope)).map(s=>[s.name,active(s.active)]));
      await check("centre branches staff/new students/new batches/new fees/plans/new","What are the centre names, codes and staff counts?","branches","branch code staff_count",
        (await listBranches(db,scope,{includeInactive:true})).map(r=>[r.name,r.code,r.staffCount]));
      await check("programmes batches/new","Which courses are active and what subjects do they cover?","courses","course status subjects",
        (await listProgrammes(db,scope,{includeInactive:true})).map(p=>[p.name,active(p.active),p.subjects.map(s=>s.name).join(", ")||null]));
      await check("admissions","Who applied and which applications were approved?","enquiries","name batch status source",
        (await listRequests(db,scope,{limit:500})).map(r=>[r.name,r.batchName,r.status,r.source]));
      await check("fees fees/payments receipts/[id] fees/ledger/[id] statement/[studentId]","Which receipts were issued, for how much and by what method?","payments","student receipt date received mode",
        (await listPayments(db,scope,{limit:1000})).map(p=>[p.studentName,p.receiptLabel,p.receivedOn,p.amountPaise/100,p.mode]),is("kind","payment"));
      await check("fees/plans fees/plans/[id] fees/ledger/[id]","What does each plan charge and how many instalments are there?","fee_plans","plan amount gst instalments",
        (await listFeePlans(db,scope)).map(p=>[p.name,p.totalPaise/100,p.gstPercent,p.instalments]));
      await check("fees/close","How much cash was expected and counted each day?","cash_close","date expected counted cashier",
        (await listCashCloses(db,scope)).map(c=>[c.closeDate,c.expectedPaise/100,c.countedPaise/100,c.closedByName]));
      const feedback=await feedbackSummary(db,scope,30);
      await check("feedback","What average ratings and response counts are shown for teachers and batches?","feedback","name responses average_rating",
        [...feedback.batches,...feedback.teachers].map(r=>[r.name,r.count,r.average]));
      await check("timetable/bulk","Which timetable changes were made and how many classes were affected?","bulk_changes","kind status classes skipped",
        (await listBulkChanges(db,scope)).map(r=>[r.kind,r.status,r.classCount,r.skippedCount]));
      await check("audit","What recent changes were made and by whom?","audit","action record name",(await listAudit(db,scope,{limit:200})).map(r=>[r.action,r.entity,r.userName]));
      await check("imports imports/[id]","What was imported and how many lines had errors?","imports","kind status rows errors",
        (await listImports(db,scope,15)).map(r=>[r.kind,r.status,r.totalRows,r.summaryT.error]));
      await check("ai fees/reminders","Which AI features are switched on?","ai_settings","branch feature status",
        (await listSwitches(db,scope)).flatMap(s=>AI_FEATURES.map(f=>[s.branchName,f.label,s.features[f.key]?"on":"off"])));
      await check("ai","Which recent AI requests failed and how long did they take?","ai_calls","branch feature status milliseconds",
        (await recentCalls(db,scope,12)).map(r=>[r.branchName,r.feature,r.status,r.latencyMs]));
      const board=await orderPage(db,scope,{});
      const shopOrders=[];
      for(const group of board.counts) for(let i=1;i<=Math.ceil(group.n/30);i++)
        shopOrders.push(...(await orderPage(db,scope,{view:"table",status:group.status,page:String(i)})).rows);
      const bills=[];
      for(let i=1;i<=100;i++){
        const page=await recentBills(db,scope,"",i);
        bills.push(...page.slice(0,30));
        if(page.length<=30) break;
      }
      await check("orders orders/[id] orders/slips","Which shop orders are in each stage and how much are they worth?","orders","order status total",
        shopOrders.map(o=>[o.number,o.status,o.total/100]));
      await check("bills/history bills/[id]","How much has been paid on each bill and what is left?","bills","bill total paid balance",
        bills.map(b=>[b.number,b.total/100,b.paid/100,(b.total-b.paid)/100]));
      await check("orders/reports","How much did the shop sell each day after reversals?","shop_sales","date bills sales reversed net_sales",
        (await storeReport(db,scope,{kind:"day"})).rows.map(([d,...v])=>[d,...v.map(Number)]));
      if(role==="super_admin"){
        const [centre]=await listBranches(db,scope);
        const saved=await loadPlan(db,scope,centre.id);
        await check("plan","Which setup questions have we answered or put off?","plan","question status",questions.map(q=>[
          q.label,planStatus(q,saved.find(a=>a.question===q.id)??{question:q.id,answer:q.banner??"",note:"",confirmed:false,later:false})]));
        const s=await systemOverview(db);
        await check("system","How many jobs are waiting, running, complete or failed?","system","queued running done failed",[[s.jobs.queued,s.jobs.running,s.jobs.done,s.jobs.failed]]);
      }
    }
  }
  for(const path of routes.filter(path=>canAccessPath(role,"/"+path) && !seen.has(path))){
    // Route permissions also admit redirects for the other role's view. No data lives on these aliases.
    const redirect=child ? ["portal","progress/[studentId]","statement/[studentId]"].includes(path) :
      path==="learn" || path.startsWith("learn/") || ["progress","statement","statement/receipt/[id]"].includes(path);
    if(!redirect) throw Error(role+" has an untested route /"+path);
  }
},180000);
