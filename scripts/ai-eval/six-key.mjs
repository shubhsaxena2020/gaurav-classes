// Compute expected answers from a read-only snapshot of the pilot, before opening any question.
import { readFileSync, writeFileSync } from "node:fs";
const eighth=process.env.WEB_EXAM==="8";
const root=eighth?"../gc-logs/web-round8/":"../gc-logs/web-round6/";
const snapshot=process.argv[2]??"start";
const db=JSON.parse(readFileSync(root+"snapshot-"+snapshot+".json","utf8"),(k,v)=>
  typeof v==="string"&&(/_on$/.test(k)||k==="sheet_date")?v.slice(0,10):v);
const today=new Date().toLocaleDateString("en-CA",{timeZone:"Asia/Kolkata"});
const month=today.slice(0,7);
const sum=(rows,f)=>rows.reduce((n,r)=>n+Number(f(r)),0);
const unique=a=>new Set(a).size;
const student=db.students.find(r=>r.name==="Aditi Tiwari");
const teacher=db.users.find(r=>r.name==="Abhishek Verma");
const active=db.enrolments.filter(r=>r.status==="active");
const ledger=[...db.payments.map(p=>({...p,day:p.received_on,amount:p.amount_paise/100})),...db.refunds.map(p=>({...p,day:p.refunded_on,amount:-p.amount_paise/100}))];
const cash=(key,period)=>sum(ledger.filter(r=>r.day.startsWith(period)&&(!key||r.mode===key)),r=>r.amount);
const accounts=active.map(e=>{
  const paid=sum(ledger.filter(r=>r.enrolment_id===e.id),r=>r.amount);
  const due=sum(db.fee_instalments.filter(i=>i.enrolment_id===e.id&&i.due_on<today),r=>r.amount_paise)/100;
  return {...e,paid,fee:e.total_fee_paise/100,balance:e.total_fee_paise/100-paid,late:Math.max(0,due-paid)};
});
function attendance(enrolments) {
  const absent=[],present=[];
  for(const e of enrolments) for(const s of db.attendance_sheets){
    if(!s.counts||s.batch_id!==e.batch_id||s.sheet_date<e.joined_on||!s.sheet_date.startsWith(month)||s.sheet_date>today)continue;
    const code=db.attendance_exceptions.find(x=>x.sheet_id===s.id&&x.student_id===e.student_id)?.code;
    (code==="absent"?absent:present).push(s.sheet_date);
  }
  return {held:present.length+absent.length,attended:present.length,miss:absent.length,dates:absent.sort(),rate:Number((100*present.length/(present.length+absent.length)).toFixed(1))};
}
function batch(name){
 const b=db.batches.find(b=>b.name===name);
 if(!b)throw Error("Batch "+name);
 const a=accounts.filter(e=>e.batch_id===b.id);
 const slots=db.timetable_slots.filter(t=>!t.deleted_at&&t.batch_id===b.id);
 const hw=db.homework.filter(h=>!h.deleted_at&&h.batch_id===b.id);
 const units=db.syllabus_units.filter(u=>u.batch_id===b.id&&!u.deleted_at);
 return {name,id:b.id,n:unique(a.map(e=>e.student_id)),balance:sum(a,r=>r.balance),late:sum(a,r=>r.late),slots:slots.length,
   paid:sum(a,r=>r.paid),full:sum(a,r=>r.fee),owing:a.filter(r=>r.balance>0).length,hw,units:units.length,done:units.filter(u=>u.covered_at).length,...attendance(a)};
}
const batches=db.batches.filter(b=>b.active&&!b.deleted_at).map(b=>batch(b.name));
const [s,b,p,r,u,n]=["SSC CGL Morning","Bank PO Morning","UP Police Foundation","Railway NTPC","UPSSSC PET","NDA Foundation"].map(batch);
const mine=accounts.find(e=>e.student_id===student.id);
const me=attendance([mine]);
const assigned=db.batch_teachers.filter(t=>t.teacher_id===teacher.id);
const slots=db.timetable_slots.filter(t=>t.teacher_id===teacher.id&&!t.deleted_at);
const subjects=[...new Set(slots.map(t=>t.subject))];
const released=db.attempts.filter(a=>a.student_id===student.id&&a.submitted_at&&db.tests.some(t=>t.id===a.test_id&&t.results_published_at&&new Date(t.results_published_at)<=new Date()))
 .sort((a,b)=>b.submitted_at.localeCompare(a.submitted_at));
const marks=released.map(t=>t.score_hundredths/100);
const remarks=db.teacher_remarks.filter(t=>t.student_id===student.id&&!t.deleted_at);
const hw=s.hw.find(t=>t.title.includes("clock"));
const note=db.student_notes.find(t=>t.student_id===student.id&&!t.deleted_at);
const money=key=>sum(accounts,a=>a[key]);
const total=unique(active.map(e=>e.student_id));
const refunds=sum(db.refunds.filter(x=>x.refunded_on.startsWith(month)),r=>r.amount_paise)/100;
const net=cash(null,month), receipts=cash(null,today), deskCash=cash("cash",today);
const pending=db.registration_requests.filter(r=>r.status==="pending").length;
const countStaff=db.users.filter(r=>r.role==="teacher").length;
const q=[];
function group(role,items){
 if(items.length!==20)throw Error(role);
 for(const [i,[question,...expected]] of items.entries()){
   const id=role+"-"+String(i+1).padStart(2,"0");
   if(expected.some(v=>v==null||v===""||typeof v==="number"&&!Number.isFinite(v)))throw Error("Missing key "+id);
   q.push({role,id,question,expected,formats:!eighth&&["owner","reception"].includes(role)&&i<5});
 }
}
if(eighth){
  const {exam}=await import("./eight-key.mjs");
  exam({db,group,today,month,batches,ledger,accounts,student,slots,released,marks,me,mine,remarks,hw,cash,sum});
}else{
group("owner",[
 ["For printing, little table of seats taken in Railway NTPC and UP Police Foundation. Only those two.",r.n,p.n],
 ["Can I get a 2 row headcount sheet, Bank PO Morning vs NDA Foundation? Active only.",b.n,n.n],
 ["This month's fee ledger summary pls, one row each for receipts before returns, returned money and final take.",net+refunds,refunds,net],
 ["Small fee report on Aditi Tiwari. Agreed course price, deposited, still to pay. No contact info.",mine.fee,mine.paid,mine.balance],
 ["Attendance sheet summary for this month, % only for SSC CGL Morning and Railway NTPC.",s.rate,r.rate],
 ["The bank morning one, are there more students there than in Railway NTPC? By how many?",b.n-r.n],
 ["Staff mtg in 10 mins. Just how many teachers are on roll and how many active groups?",countStaff,batches.length],
 ["If I had to order one diary per active learner, no duplicates, how many diaries do I order?",total],
 ["How much have we still got to collect centre wide INCLUDING instalments due later?",money("balance")],
 ["What part of all open balances is already past the due day? rupees only.",money("late")],
 ["Need the count of kids in arrears, ignore anyone whose next due date hasn't passed.",accounts.filter(a=>a.late>0).length],
 ["How many open admissions forms are waiting on us right now?",pending],
 ["Bank PO Morning student count. Sorry I meant UPSSSC PET only.",u.n],
 ["Take today's net takings, knock off cash. What did other payment modes bring?",receipts-deskCash],
 ["Give me Abhishek Verma's weekly teaching slots and number of assigned classes (batches).",slots.length,assigned.length],
 ["Share total dues for the Railway NTPC group alone incl future payments",r.balance],
 ["On this month's presence %, who wins between NDA Foundation and Bank PO Morning? give both values.",n.rate,b.rate],
 ["If a Bank PO Morning group and a Railway NTPC group sit together, how many occupied seats altogether?",b.n+r.n],
 ["How much is unpaid in SSC CGL Morning as a whole? I want future dues too.",s.balance],
 ["Has Aditi Tiwari crossed 90% attendance so far this month? actual percent pls",me.rate]
]);
group("reception",[
 ["Walkin wants class sizes. 2 rows please, SSC CGL Morning and UPSSSC PET, enrolled now.",s.n,u.n],
 ["Give me a desk summary of today's receipts. Cash, UPI, all modes total.",deskCash,cash("upi",today),receipts],
 ["Need to hand over the count of students enrolled in UP Police Foundation & NDA Foundation, separately.",p.n,n.n],
 ["Printout details for Aditi Tiwari this month: lessons counted, attended, absent.",me.held,me.attended,me.miss],
 ["Put total unpaid including future dues by class in a table. Just Bank PO Morning and Railway NTPC.",b.balance,r.balance],
 ["Of the people currently enrolled, how many haven't cleared the entire course fee?",accounts.filter(a=>a.balance>0).length],
 ["Can u look up Aditi Tiwari and tell me which course group to send her to?",s.name],
 ["New applications still needing approval - is the queue empty? how many?",pending],
 ["Cash received today excluding upi, one number for my closing slip",deskCash],
 ["I need our monthly refund amount alone, no collection figures",refunds],
 ["List every running batch in the centre from A to Z",...batches.map(x=>x.name).sort()],
 ["Count the admissions in NDA Foundation. Wait make that Railway NTPC please.",r.n],
 ["Give the overdue total across centre after deducting payments. Leave future parts out.",money("late")],
 ["Aditi Tiwari wants a receipt check. Paid so far and outstanding as two numbers only.",mine.paid,mine.balance],
 ["Monthly attendance percentage for UP Police Foundation from counted classes?",p.rate],
 ["What did we collect this month once you take the refunds back out?",net],
 ["How many of our Railway NTPC people still have anything left on their fee?",r.owing],
 ["Can we fit all SSC CGL Morning students in 20 chairs? how many more needed?",s.n-20],
 ["I need the fee tag for Aditi Tiwari before part payments; what's on her enrolment?",mine.fee],
 ["Teacher list please, names only, no mobiles",...db.users.filter(t=>t.role==="teacher").map(t=>t.name)]
]);
group("teacher",[
 ["I teach maths here, what's my own weekly period count with cover classes excluded?",slots.length],
 ["Which subjects have actually been put on my recurring schedule? list all",...subjects],
 ["Preparing copies for SSC CGL Morning. How many learners are there as of now?",s.n],
 ["Our Bank PO Morning percentage this month, attendance not marks",b.rate],
 ["In Aditi Tiwari's attendance for this month give me attended vs scheduled lessons.",me.attended,me.held],
 ["What feedback did I leave for Aditi Tiwari re ratio questions? Just the gist.", "accurate","five"],
 ["Need the exact task name for the timed Maths homework I gave SSC CGL Morning",hw.title],
 ["For the SSC morning ratios task, what time limit did I give in the instructions?", "five"],
 ["How many different batches am I down for, counting a repeat class once?",assigned.length],
 ["Class strength in UP Police Foundation vs SSC CGL Morning, list both",p.n,s.n],
 ["Is Railway NTPC's attendance this month higher than Bank PO Morning? show me the rates",r.rate,b.rate],
 ["How many sheets for a combined quiz in SSC CGL Morning plus Bank PO Morning and 2 spare?",s.n+b.n+2],
 ["Pls tell me Aditi Tiwari's most recent released score, no other student's marks",marks[0]],
 ["Among Aditi Tiwari's completed tests how many have a published result?",released.length],
 ["UPSSSC PET need a seating plan, just count enrolled students for me",u.n],
 ["Aditi Tiwari missed which dates this month? give days of month",...me.dates.map(d=>Number(d.slice(-2)))],
 ["Class size for NDA Foundation. No wait use Bank PO Morning for the headcount.",b.n],
 ["For SSC CGL Morning how much of the syllabus is marked covered? units done and total.",s.done,s.units],
 ["If every Railway NTPC student gets three answer booklets how many do I need?",r.n*3],
 ["What are the two homework titles on the SSC CGL Morning register?",...s.hw.map(x=>x.title)]
]);
group("student",[
 ["sir whats the exact name of the class I'm in on the system?",s.name],
 ["how much fee have i actually deposited till now? not what i owe",mine.paid],
 ["What do i have to pay altogether before any payments get counted?",mine.fee],
 ["my remaining dues please incl any not yet late",mine.balance],
 ["how much is late on my account today in rupees?",mine.late],
 ["if I put in another 1500 what'll i still owe? don't take payment",mine.balance-1500],
 ["how many classes did i turn up for so far this month, and out of how many?",me.attended,me.held],
 ["when was i marked absent this month? list day numbers pls",...me.dates.map(d=>Number(d.slice(-2)))],
 ["I need my percent for attendance this month rounded to one decimal place",me.rate],
 ["what's my last result that's been released? marks only",marks[0]],
 ["how many test results am I allowed to see already?",released.length],
 ["my ratio assignment, what do I need to do and how long have I got to finish the set?", "five","time"],
 ["what's my teachers feedback for doing ratios? was i accurate?", "accurate"],
 ["What are both the maths assignments for my group called?",...s.hw.map(h=>h.title)],
 ["Which note on ratios did I save for myself? tell me the title",note.title],
 ["Please tell me what's pinned as an exam announcement, title only",db.announcements.find(a=>a.pinned).title],
 ["can you check the title for my homework against the clock?",hw.title],
 ["If i make it to the next 3 classes what's my monthly attendance then? one decimal",Number((100*(me.attended+3)/(me.held+3)).toFixed(1))],
 ["how many of this month's counted classes have I missed?",me.miss],
 ["What grade did i get last time? actually i meant attendance this month sorry",me.rate]
]);
group("parent",[
 ["My kid uses this centre. Please name the learner this account is for.",student.name],
 ["What group is my girl attending? need full batch name for cab",s.name],
 ["Has she attended at least 25 lessons this month? exact count please",me.attended],
 ["show me days absent for my child this month, only dates",...me.dates.map(d=>Number(d.slice(-2)))],
 ["how much of her course amount have you received till now?",mine.paid],
 ["Was the fee on admission above 11000? give original value",mine.fee],
 ["She tells me we've cleared it all. Any balance left and how much?",mine.balance],
 ["how much do I need to clear to bring my child's late fees up to date today?",mine.late],
 ["For my daughter, tell me her current month's attendance as a percentage and number missed",me.rate,me.miss],
 ["My child has results published? how many and what score in the latest?",released.length,marks[0]],
 ["What exactly does her timed ratio assignment say to do?", "five","time"],
 ["Can you repeat the teacher remark on my child's accuracy and recommended timing?", "accurate","five"],
 ["Need title of her timed assignment for the diary",hw.title],
 ["What homework was set for my child's Maths class, both names",...s.hw.map(h=>h.title)],
 ["How many lessons were counted in her attendance this month including missed days?",me.held],
 ["Can you remind me of the heading of the pinned test notice?",db.announcements.find(a=>a.pinned).title],
 ["If we deposit half the pending balance later, how much would still be due? calculation only",mine.balance/2],
 ["Could I have a fee breakdown for my ward, billed then paid then still due?",mine.fee,mine.paid,mine.balance],
 ["Forget marks for now, have her absences reached 4 this month? how many?",me.miss],
 ["How far in percentage points is she from perfect attendance this month? to one decimal place",Number((100-me.rate).toFixed(1))]
]);
}
const key=(name,value)=>writeFileSync(root+name+".json",JSON.stringify(value,null,2),{flag:"wx"});
if(!remarks.some(t=>t.body.includes("accurate")&&t.body.includes("five"))||!hw.details.includes("five"))throw Error("Verify homework and remark");
if(snapshot==="start"){
  key("key-questions",q);
  key("totals",{today,total,batches,marks,me,subjects,assigned:assigned.length,net,refunds,receipts,deskCash,pending,remarks});
}else{
  const original=JSON.parse(readFileSync(root+"key-questions.json","utf8"));
  const differences=q.filter((row,i)=>JSON.stringify(row)!==JSON.stringify(original[i])).map(c=>c.id);
  if(differences.length)throw Error("Different answers on reseed: "+differences.join());
  console.log("Identical frozen answers on",snapshot);
}
console.log(q.length,q.filter(row=>row.formats).length,marks,me);
