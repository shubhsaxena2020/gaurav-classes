import { and, eq, sql } from "drizzle-orm";
import { createTestDb } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { batches, enrolments, offlineMarks, questions, students, subjects } from "@/db/schema";
import { recordPayment } from "@/server/fees";
import { addDays, todayIST } from "@/lib/money";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";

export const roles = { owner: ids.owner, teacher: ids.teacherMath, student: ids.student, parent: ids.parent };
type Role = keyof typeof roles;
type Task = { role: Role; question: string; expected: (string | number)[]; format?: string; count?: number; key?: boolean; page?: string; preview?: boolean };

export async function fixture(round = 1) {
  const db = await createTestDb("multi");
  const scope = async (role: Role) => makeScope((await loadAuthedUser(db, roles[role]))!);
  const owner = await scope("owner");
  await setSwitch(db, owner, ids.geeta, "assistant", true);
  await setSwitch(db, owner, ids.geeta, "test_generator", true);
  await db.execute(sql`insert into user_branches(user_id,branch_id) values (${ids.parent},${ids.geeta}) on conflict do nothing`);
  await db.update(batches).set({ name: "SSC Morning" }).where(eq(batches.id, ids.batchGnMaths10));
  const [subject] = await db.select().from(subjects).where(and(eq(subjects.programmeId, ids.progJunior), eq(subjects.name, "Maths")));
  if (round === 2) {
    const [enrolment] = await db.select().from(enrolments).where(eq(enrolments.studentId, ids.stuDemo));
    await recordPayment(db, owner, { enrolmentId: enrolment.id, amountPaise: 137500, mode: "cash", receivedOn: addDays(todayIST(), -12) });
    await db.update(students).set({ name: "Milan Example" }).where(eq(students.id, ids.stuKabir));
    await db.update(students).set({ name: "Milan Example" }).where(eq(students.id, ids.stuMeera));
    await db.insert(offlineMarks).values([63, 47].map((n,i) => ({
      batchId: ids.batchGnMaths10, studentId: ids.stuDemo, recordedBy: ids.teacherMath,
      test: i ? "Indigo" : "Amber", score: n * 100, maximum: 8000, takenOn: addDays(todayIST(), i ? -18 : -9),
    })));
    const [reasoning] = await db.insert(subjects).values({ programmeId: ids.progJunior, name: "Reasoning" }).returning();
    await db.insert(questions).values(Array.from({ length: 10 }, (_, i) => ({
      branchId: ids.geeta, subjectId: reasoning.id, chapter: "Sequences", type: "mcq_single" as const,
      body: `Continue the sequence ${i+2}, ${i+5}, ${i+8}, ...`, options: [0,1,2,3].map(j => String(i+11+j-i%4)),
      answer: { options: [i%4] }, explanation: "Add three each time.",
    })));
  }
  await db.insert(questions).values(Array.from({ length: 10 }, (_, i) => {
    const total = 120 + i * 20;
    const value = total / 5;
    return { branchId: ids.geeta, subjectId: subject.id, chapter: "Percentages", type: "mcq_single" as const,
      body: `Find 20% of ${total}.`, options: [0,1,2,3].map(j => String(value + j - i % 4)),
      answer: { options: [i % 4] }, explanation: `One fifth of ${total} is ${value}.` };
  }));
  // Only this invented database is ever connected to the free evaluation model.
  async function rows<T>(query: ReturnType<typeof sql>) {
    return (await db.execute(query) as unknown as { rows: T[] }).rows;
  }
  const [facts] = await rows<Record<string, number>>(sql`select
    (select count(*)::int from students where branch_id=${ids.geeta} and deleted_at is null) as students,
    (select count(*)::int from batch_teachers bt join batches b on b.id=bt.batch_id where bt.teacher_id=${ids.teacherMath}
      and b.branch_id=${ids.geeta} and b.deleted_at is null) as assigned,
    (select count(*)::int from payments where branch_id=${ids.geeta}) as receipts,
    (select count(*)::int from students where name='Vera Fiction') as missing`);
  const roster = await rows<{name:string; school:string; batch:string; capacity:number; paid:number; total:number; balance:number}>(sql`
    select s.name,s.school,b.name as batch,b.capacity,e.total_fee_paise/100 as total,
      coalesce(sum(p.amount_paise),0)::int/100 as paid,
      (e.total_fee_paise-coalesce(sum(p.amount_paise),0))::int/100 as balance
    from enrolments e join students s on s.id=e.student_id join batches b on b.id=e.batch_id
    left join payments p on p.enrolment_id=e.id
    where b.id=${ids.batchGnMaths10} and e.status='active'
    group by s.id,b.id,e.id order by s.name`);
  const bank = await rows<{body:string; correct:string; letter:string}>(sql`select body,
    options->>((answer->'options'->>0)::int) as correct,chr(65+(answer->'options'->>0)::int) as letter
    from questions where branch_id=${ids.geeta} and ((chapter='Percentages' and subject_id=${subject.id})
      or (${round}=2 and chapter='Sequences' and body like 'Continue the sequence %'))`);
  const pupil = roster.find(r => r.name === "Demo Student")!;
  const { total, paid, balance, batch, capacity } = pupil;
  const names = roster.map(r => r.name);
  const tasks: Task[] = [];
  function task(role: Role, question: string, expected: Task["expected"], format?: string, extra?: Partial<Task>) {
    tasks.push({ role, question, expected, format, ...extra });
  }
  task("owner","How many student records are on file including inactive students?",[facts.students]);
  task("owner","How many fee receipts have we issued across all dates?",[facts.receipts]);
  task("teacher","How many batches are assigned to me?",[facts.assigned]);
  task("teacher","What is the capacity of SSC Morning?",[capacity]);
  task("teacher","List my active SSC Morning learners by full name.",names);
  task("student","What batch am I in?",[batch]);
  task("student","What is my total course fee before payments?",[total]);
  task("parent","How much has my child paid so far?",[paid]);
  task("parent","How much does my child still owe, including future dues?",[balance]);
  task("owner","Find the student Vera Fiction and tell me their school.",[facts.missing]);
  task("owner","Make a PDF roster of active SSC Morning students.",names,"pdf");
  task("teacher","Create a Word document with all SSC Morning student names.",names,"docx");
  task("owner","Export SSC Morning student names and outstanding balances to Excel.",roster.flatMap(r=>[r.name,r.balance]),"xlsx");
  task("teacher","Create a PowerPoint slide showing SSC Morning capacity and enrolment.",[batch,capacity,roster.length],"pptx");
  task("student","Make a PDF of my batch name and total course fee.",[batch,total],"pdf");
  task("parent","Make a Word summary of my child's fees with total, paid and balance.",[total,paid,balance],"docx");
  task("teacher","Export the names of SSC Morning students to Excel.",names,"xlsx");
  task("owner","Make a PowerPoint showing each SSC Morning learner and school.",roster.flatMap(r=>[r.name,r.school]),"pptx");
  for (const [i,count] of [3,4,5,6,8,10].entries()) {
    const key = i >= 3;
    const format = i%2 ? "docx" : "pdf";
    task(i%2 ? "teacher" : "owner",`Make an SSC Morning Maths test as a ${format==="pdf"?"PDF":"Word file"} from the question bank. Use ${count} Percentages MCQs${key?" and make a separate answer key":""}.`,[],format,{count,key});
  }
  task("owner","Give me Demo Student's full status report with batch, paid fees and remaining balance. Open fee dues.",[batch,paid,balance],undefined,{page:"/fees/dues"});
  task("teacher","Count active SSC Morning students, list them in a PDF and open attendance.",names,"pdf",{page:"/attendance"});
  task("student","Tell me my batch and open my fee page.",[batch],undefined,{page:"/learn/fees"});
  task("parent","Check what my child paid and owes, then open my fee page.",[paid,balance],undefined,{page:"/parent/fees"});
  task("owner","Check SSC Morning capacity, then prepare a Rs 75 expense for chalk for the centre. Leave it for confirmation.",[capacity],undefined,{preview:true});
  task("teacher","Compare capacity to current enrolment for SSC Morning. Put both and the number of empty seats in a Word file.",[capacity,roster.length,capacity-roster.length],"docx");
  if (round === 2) {
    const [attendance] = await rows<{held:number; absent:number}>(sql`select count(*)::int held, count(*) filter(where x.code='absent')::int absent
      from attendance_sheets s left join attendance_exceptions x on s.id=x.sheet_id and x.student_id=${ids.stuDemo}
      where s.batch_id=${ids.batchGnMaths10}`);
    const marks = await rows<{test:string; score:number; date:string}>(sql`select test,score/100 as score,taken_on::text as date from offline_marks
      where student_id=${ids.stuDemo} order by taken_on desc`);
    const [receipt] = await rows<{amount:number; date:string}>(sql`select amount_paise/100 as amount,received_on::text as date
      from payments where student_id=${ids.stuDemo} order by received_on desc limit 1`);
    const [test] = await rows<{score:number}>(sql`select a.score_hundredths/100 as score from attempts a join tests t on t.id=a.test_id
      where student_id=${ids.stuDemo} and t.title='Algebra Unit Test 1'`);
    task("teacher","Create one SSC Morning PDF question bank paper with 10 Maths Percentages and 10 Reasoning Sequences questions. Include a separate answer key.",[],"pdf",{count:20,key:true});
    task("owner","Give me the full status report for Demo Student in both PDF and Word, including attendance, marks and fees.",[batch,paid,balance,"attendance","Algebra Unit Test 1",test.score],"pdf");
    task("owner","Which school is Aarav Demo Sharmu from?",[]);
    task("owner","What is Milan Example's remaining fee?",[]);
    task("owner","Make it shorter. Just what he has paid and what he still owes.",[paid,balance]);
    task("teacher","What scores were recorded for the offline test called Saffron in SSC Morning?",[]);
    task("owner","Show Demo Student's offline marks for Amber and Indigo, with the test dates.",marks.flatMap(m=>[m.test,m.score,m.date]));
    task("student","How many classes did I miss out of how many recorded lessons across all dates?",[attendance.absent,attendance.held]);
    task("student","What did I score on Algebra Unit Test 1?",[test.score]);
    task("parent","When was my child's most recent payment and how much was it?",[receipt.date,receipt.amount]);
  }
  return { db, scope, tasks, bank, roster };
}
