// The key is computed from the read-only local pilot snapshot. No assistant tools are used.
export function exam({db,group,today,month,batches,ledger,accounts,student,slots,released,marks,me,mine,remarks,hw,cash,sum}){
  const [s,b,p,r,u,a,t,n,e,k]=batches;
  const capacity=x=>db.batches.find(y=>y.id===x.id).capacity;
  const free=x=>capacity(x)-x.n;
  const minutes=sum(slots,x=>x.end_min-x.start_min);
  const payments=db.payments.filter(x=>x.student_id===student.id).sort((x,y)=>x.received_on.localeCompare(y.received_on));
  const first=payments[0],last=payments.at(-1),older=released.at(-1),recent=released[0];
  const test=x=>db.tests.find(t=>t.id===x.test_id);
  const amount=x=>x.amount_paise/100;
  const pct=(a,b)=>+(100*a/b).toFixed(1);
  const missed=me.dates.map(v=>+v.slice(-2));
  const count=(mode,date)=>db.payments.filter(x=>x.mode===mode&&x.received_on.startsWith(date)).length;
  const ind=db.fee_instalments.filter(x=>x.enrolment_id===mine.id).sort((x,y)=>x.seq-y.seq);
  const weekly=db.timetable_slots.filter(x=>x.batch_id===s.id&&!x.deleted_at);
  const start=x=>String(Math.floor(x.start_min/60)).padStart(2,"0")+":"+String(x.start_min%60).padStart(2,"0");
  const work=s.hw.find(x=>x.id!==hw.id);
  const open=db.tests.find(x=>x.batch_id===s.id&&!x.results_published_at&&x.status==="published");
  const pay=x=>x.amount_paise/100;
  const amounts=ledger.filter(x=>x.day===today&&x.amount>0).map(x=>x.amount);
  if(s.name!=="SSC CGL Morning"||k.name!=="Bank Clerk Evening"||!remarks[0].body.includes("lose time"))throw Error("Verify fixture");
  group("owner",[
    ["Are more than 85 percent of our seats occupied across all running batches? Give occupancy to one decimal.",pct(sum(batches,x=>x.n),sum(batches,capacity))],
    ["Break down the fees paid so far by the two evening groups. Separate figures for SSC CHSL Evening and Bank Clerk Evening.",e.paid,k.paid],
    ["Which single active batch has the largest roll, and how large?",s.name,s.n],
    ["How much of the agreed fee is already paid for Airforce Science, in rupees?",a.paid],
    ["Would both NDA Foundation and Airforce Science fit in a 35-seat bus together? Give excess or spare seats.",n.n+a.n-35],
    ["What is this month's value of bank mode collections after returns? Leave out UPI.",cash("bank",month)],
    ["For this month only, total the physical cash and UPI separately after any refunds.",cash("cash",month),cash("upi",month)],
    ["What was our biggest single incoming fee payment today?",Math.max(...amounts)],
    ["How many separate UPI receipts were issued today? Count receipts, not rupees.",count("upi",today)],
    ["I need total agreed course fees on active enrolments for UP Police Foundation, regardless of what is due.",p.full],
    ["How many batches have fewer than 17 active enrolments?",batches.filter(x=>x.n<17).length],
    ["For Bank PO Morning subtract the overdue rupees from all unpaid rupees. How much is still to come but isn't late?",b.balance-b.late],
    ["Is this month's TGT English attendance above 80 percent? State actual percentage.",t.rate],
    ["In UPSSSC PET what is the gap between enrolled and capacity?",free(u)],
    ["Combined fee receipts today net of refunds, divided equally between two counters, gives how much per counter?",cash(null,today)/2],
    ["How many seats are still vacant across every active group combined?",sum(batches,free)],
    ["Rank the two evening groups by total fee still unpaid, include future amounts. State both figures.",e.balance,k.balance],
    ["Add up Abhishek Verma's normal teaching minutes in a full week, no substitutions.",minutes],
    ["Please count fully paid enrolments in TGT English only.",t.n-t.owing],
    ["How many refunds, by transaction count, were entered this month?",db.refunds.filter(x=>x.refunded_on.startsWith(month)).length]
  ]);
  group("reception",[
    ["A parent needs seat availability and the full capacity for SSC CHSL Evening.",free(e),capacity(e)],
    ["What time does Railway NTPC start on Mondays according to the weekly roster?",start(db.timetable_slots.find(x=>x.batch_id===r.id&&x.weekday===1))],
    ["Do we currently have more enrollees in SSC CHSL Evening or Bank Clerk Evening? Tell me the margin.",e.name,e.n-k.n],
    ["Can the Bank PO Morning group accommodate four new learners right now? Give the available count.",free(b)],
    ["Tell me which hall is on the SSC CGL Morning Wednesday schedule.",weekly.find(x=>x.weekday===3).room],
    ["How many active enrolments have cleared the entire fee across the centre?",accounts.filter(x=>x.balance===0).length],
    ["List the names of groups with exactly 15 active learners.",...batches.filter(x=>x.n===15).map(x=>x.name)],
    ["What is today's count of cash fee transactions, ignoring other modes?",count("cash",today)],
    ["Tell me both values for UP Police Foundation, fees collected so far and remaining total to be paid.",p.paid,p.balance],
    ["For the SSC morning learner Aditi Tiwari, what amount and mode were used on her most recent receipt?",pay(last),last.mode],
    ["Check if Aditi Tiwari's agreed fee is split into equal parts. Number and size of instalments please.",ind.length,amount(ind[0])],
    ["When did Aditi Tiwari enrol in her current batch? I need the joining date.",mine.joined_on],
    ["The first payment by Aditi Tiwari was for how much, on what date?",pay(first),first.received_on],
    ["Do Aditi Tiwari's records show any discount on her course price? Give rupees.",mine.discount_paise/100],
    ["I need posted attendance percentage for UPSSSC PET this month, then TGT English.",u.rate,t.rate],
    ["If every student in NDA Foundation gets two ID photos printed plus six spare prints, how many prints?",2*n.n+6],
    ["How many fee payments did Aditi Tiwari make across all dates?",payments.length],
    ["Count the different active batches that start at or after 6 pm based on recurring slots.",new Set(db.timetable_slots.filter(x=>!x.deleted_at&&x.start_min>=1080).map(x=>x.batch_id)).size],
    ["Which batches have at least 20 enrolled right now?",...batches.filter(x=>x.n>=20).map(x=>x.name)],
    ["Do we have enough seats for six more students in Railway NTPC? How many seats are open?",free(r)]
  ]);
  group("teacher",[
    ["What days of the week have I got Maths for SSC CGL Morning?",...slots.filter(x=>x.batch_id===s.id&&x.subject==="Maths").map(x=>["","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"][x.weekday])],
    ["How many minutes is one of my normal SSC CGL Morning Maths periods?",weekly[0].end_min-weekly[0].start_min],
    ["What is my first scheduled start on a Friday?",start(slots.filter(x=>x.weekday===5).sort((a,b)=>a.start_min-b.start_min)[0])],
    ["Which room do I use for my first Monday lesson?",slots.filter(x=>x.weekday===1).sort((a,b)=>a.start_min-b.start_min)[0].room],
    ["Count my regular classes on Tuesday only.",slots.filter(x=>x.weekday===2).length],
    ["Percentage of syllabus units finished for Bank PO Morning? Round to one decimal.",pct(b.done,b.units)],
    ["For Railway NTPC, list completed and pending unit counts separately.",r.done,r.units-r.done],
    ["How many pending syllabus units does UP Police Foundation have?",p.units-p.done],
    ["What percentage of SSC CGL Morning's syllabus is covered to date?",pct(s.done,s.units)],
    ["How many students would be left without a partner if I pair up everyone in Bank PO Morning?",b.n%2],
    ["How many teams of four can I form in SSC CGL Morning, with nobody left out?",s.n/4],
    ["Print three worksheets per student for UPSSSC PET plus two for me. Total please.",3*u.n+2],
    ["What was the due date of Percentages revision for SSC CGL Morning?",work.due_on],
    ["What should the class note down during Ratios against the clock, apart from solving?", "lose time"],
    ["Who put the ratio homework on the SSC CGL Morning register?",hw.created_by_name],
    ["What's the title and posted score of Aditi Tiwari's earlier released test, before the latest?",test(older).title,marks.at(-1)],
    ["Did Aditi Tiwari's score improve from Foundation check to Accuracy drill? Give the increase.",marks[0]-marks.at(-1)],
    ["How many correct and wrong responses did Aditi Tiwari have on Accuracy drill?",recent.correct,recent.wrong],
    ["If Aditi Tiwari attends her next two sessions, what will her monthly attendance be to one decimal?",pct(me.attended+2,me.held+2)],
    ["Which was Aditi Tiwari's last absence this month? Give just the date.",me.dates.at(-1)]
  ]);
  group("student",[
    ["How many questions did I get right in my Foundation check?",older.correct],
    ["In Accuracy drill how many of my answers were wrong?",recent.wrong],
    ["What was my total score over my two released papers added together?",sum(marks,x=>x)],
    ["Give the name of the paper where I got my higher mark.",test(recent).title],
    ["Is my published Accuracy drill score more than 2 marks above my Foundation check score? Tell me by how much it rose.",marks[0]-marks.at(-1)],
    ["Was I marked absent during the first half of this month? Give the day numbers up to the 15th only.",...missed.filter(x=>x<=15)],
    ["If I miss my very next class, what's my attendance percentage for the month then? Round to one decimal.",pct(me.attended,me.held+1)],
    ["For this month how many more classes have I attended than missed?",me.attended-me.miss],
    ["How much was the very first deposit on my account?",pay(first)],
    ["My latest receipt shows which payment method and amount?",last.mode,pay(last)],
    ["What fraction of my agreed fees have I paid, expressed as a percentage to one decimal?",pct(mine.paid,mine.fee)],
    ["If I split my whole unpaid amount evenly over four weeks, what do I set aside each week?",mine.balance/4],
    ["What is the date of the last instalment on my original payment schedule?",ind.at(-1).due_on],
    ["Which subject do I have on Thursday according to the weekly plan?",weekly.find(x=>x.weekday===4).subject],
    ["On Friday morning how long does my scheduled class last in minutes?",weekly[0].end_min-weekly[0].start_min],
    ["Which room is my Monday class in?",weekly.find(x=>x.weekday===1).room],
    ["When was the revision sheet work on percentages due?",work.due_on],
    ["My homework says read a percentages sheet. How many examples must I come up with?", "two"],
    ["The note on ratio work says I should keep track of what while practising?", "lose time"],
    ["How many minutes is my open Timed practice paper meant to take?",open.duration_min]
  ]);
  group("parent",[
    ["Which of my child's two published results was the lower one? Name and marks please.",test(older).title,marks.at(-1)],
    ["How many correct answers in total did my child give over her two published tests?",older.correct+recent.correct],
    ["How many did she leave blank in Accuracy drill?",recent.skipped],
    ["My daughter's average across all released marks to two decimal places?",sum(marks,x=>x)/marks.length],
    ["Tell me the score difference between her two published tests, with both titles.",marks[0]-marks.at(-1),test(older).title,test(recent).title],
    ["What was the earliest day she missed this month?",me.dates[0]],
    ["How many lessons has she missed after the 15th this month?",missed.filter(x=>x>15).length],
    ["If she attends her next three classes, what would her monthly attendance percentage look like? One decimal.",pct(me.attended+3,me.held+3)],
    ["How many lessons short of perfect attendance is she for the month? Also give the total lessons counted.",me.miss,me.held],
    ["When did my child join her current group?",mine.joined_on],
    ["Please compare my child's earliest and latest payment amounts. How much smaller was the most recent?",pay(first)-pay(last)],
    ["How much has our family paid this month alone?",sum(payments.filter(x=>x.received_on.startsWith(month)),pay)],
    ["How many receipts altogether are posted against my child's fees?",payments.length],
    ["What percentage of her full course fee is still unpaid, one decimal place?",pct(mine.balance,mine.fee)],
    ["Could I clear her outstanding fee with three instalments of 2200? Tell me any shortfall.",mine.balance-6600],
    ["Our child's fee schedule originally had what amount due on the first instalment and when?",amount(ind[0]),ind[0].due_on],
    ["Did the teacher ask her to record where she slows down or to rewrite the entire set? Check the feedback.", "lose time"],
    ["Which teacher wrote the comment about her accuracy?",remarks[0].teacher_name],
    ["Which subject does my child have on a Sunday in her regular class?",weekly.find(x=>x.weekday===7).subject],
    ["When does her Monday class start and what room?",start(weekly.find(x=>x.weekday===1)),weekly.find(x=>x.weekday===1).room]
  ]);
}