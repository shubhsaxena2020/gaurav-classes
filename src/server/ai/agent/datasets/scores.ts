import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { attemptAnswers, attempts, students, testQuestions, tests } from "@/db/schema";
import { todayIST } from "@/lib/money";
import type { StudentContext } from "../../../access";
import { branchCond } from "../../../scope";
import { listTests, reviewAnswers, studentTests } from "../../../tests";
import { execRows } from "../../../attendance";
import type { ToolCtx } from "../tools";
import type { Range, Row } from "./base";

function paperMaxima(db:ToolCtx["db"], ids:string[]) {
  const q=testQuestions;
  return db.select({ id: q.testId, marks: sql<number>`sum(${q.marks})`.as("marks") })
    .from(q).where(inArray(q.testId, ids)).groupBy(q.testId).as("maxima");
}

// Use the report's authorised test list. A full ranking and a second paper lookup are unnecessary here.
export async function releasedScores({db,scope}:ToolCtx, tests:Row[], range:Range) {
  const papers=tests.filter(t=>t.status==="closed" && t.results_status==="published" &&
    (!range.from || String(t.date)>=range.from) && (!range.to || String(t.date)<=range.to));
  const dates=new Map(papers.map(t=>[String(t.test_id),t.date]));
  if(!dates.size) return [];
  const a=attempts, ids=[...dates.keys()], maxima=paperMaxima(db,ids);
  const rows=await db.select({id:a.testId, attempts:sql<number>`count(*)::int`,
    score:sql<number>`sum(coalesce(${a.scoreHundredths},0))::float8/100`,
    maximum:sql<number>`coalesce(sum(${maxima.marks}),0)::float8/100`})
    .from(a).leftJoin(maxima,eq(maxima.id,a.testId))
    .where(and(branchCond(scope,a.branchId),inArray(a.testId,ids),isNotNull(a.submittedAt))).groupBy(a.testId);
  return rows.map(({id,...r})=>({...r,date:dates.get(id)!}));
}

// Reuse the visible papers already selected for this teacher. No student rows cross the driver.
export async function teacherScores({ db, scope }: ToolCtx, papers: Row[]) {
  const ids = papers.map(p => String(p.test_id));
  const a = attempts, maxima=paperMaxima(db,ids);
  const rows = await db.select({ id: a.batchId, attempts: sql<number>`count(*)::int`,
    average: sql<number>`round(avg(coalesce(${a.scoreHundredths},0))/100,1)::float8`,
    maximum: sql<number>`round(avg(${maxima.marks})/100,1)::float8`,
    percent: sql<number>`round(100.0*sum(coalesce(${a.scoreHundredths},0))/nullif(sum(${maxima.marks}),0),1)::float8` })
    .from(a).leftJoin(maxima, eq(maxima.id, a.testId)).where(and(inArray(a.testId, ids),
      branchCond(scope, a.branchId), isNotNull(a.submittedAt))).groupBy(a.batchId);
  return rows.map(({ id, ...r }) => ({ ...r, batch: papers.find(p => p.batch_id === id)!.batch }));
}

export type QuestionCount = {test:string;batch:string;question:number;wrong:number;attempts:number};

// Rank the whole paper before selecting a student. Load only the selected attempts' answers.
export async function examRows({ db, scope, now }: ToolCtx, range: Range, child?: StudentContext, topics = true, releasedOnly = false, questionCounts?: Map<string,QuestionCount>) {
  const list = child ? (await studentTests(db, child, now)).filter(t => t.state === "results") : (await listTests(db, scope, now)).filter(t => !releasedOnly || (t.resultsPublished && t.phase === "closed"));
  const visible = list.filter(t => (!range.batchIds || range.batchIds.includes(t.batchId)) &&
    (!range.from || todayIST(t.endsAt) >= range.from) && (!range.to || todayIST(t.endsAt) <= range.to));
  const ids = child ? [child.studentId] : range.studentIds;
  const a = attempts;
  const papers = new Map(visible.map(t => [t.id, t]));
  const ranked = db.select({ attempt: a.id, student: a.studentId, test: a.testId, score: a.scoreHundredths, correct:a.correct, wrong:a.wrong, skipped:a.skipped,
    rank: sql<number>`(rank() over (partition by ${a.testId} order by coalesce(${a.scoreHundredths},0) desc))::int`.as("position"),
    average: sql<number>`round(avg(coalesce(${a.scoreHundredths},0)) over (partition by ${a.testId}))::int`.as("average"),
    participants: sql<number>`(count(*) over (partition by ${a.testId}))::int`.as("participants") })
    .from(a).innerJoin(tests, eq(a.testId, tests.id)).where(and(inArray(a.testId, [...papers.keys()]), isNotNull(a.submittedAt),
      branchCond(scope, a.branchId), range.teacherId ? eq(tests.createdBy, range.teacherId) : undefined,
      ids ? sql`${a.testId} in (select test_id from attempts own where own.student_id in (${ids.length ? sql.join(ids.map(id => sql`${id}::uuid`), sql`,`) : sql`null`}) and own.submitted_at is not null)` : undefined)).as("ranked");
  const selected = await db.select({ r: { attempt: ranked.attempt, student: ranked.student, test: ranked.test,
    correct:ranked.correct, wrong:ranked.wrong, skipped:ranked.skipped,
    score: ranked.score, rank: ranked.rank, average: ranked.average, participants: ranked.participants },
    name: students.name }).from(ranked).innerJoin(students, eq(students.id, ranked.student))
    .where(and(branchCond(scope, students.branchId), ids ? inArray(ranked.student, ids) : undefined)).orderBy(ranked.test, ranked.rank, ranked.attempt);
  const marks: Row[] = [], parts: Row[] = [];
  if (!selected.length) return { marks, parts };
  const paperIds = [...new Set(selected.map(x => x.r.test))];
  const [questions, answers] = await Promise.all([
    db.select().from(testQuestions).where(inArray(testQuestions.testId, paperIds)),
    topics ? db.select().from(attemptAnswers).where(sql`${attemptAnswers.attemptId} in (select jsonb_array_elements_text(${JSON.stringify(selected.map(x => x.r.attempt))}::jsonb)::uuid)`) : [],
  ]);
  const qs = Map.groupBy(questions, q => q.testId);
  const responses = Map.groupBy(answers, r => r.attemptId);
  const dates = new Map(visible.map(t => [t.id, todayIST(t.endsAt)]));
  for (const { r, name } of selected) {
    const t = papers.get(r.test)!;
    const info = { batch_id: t.batchId, test_id: t.id, test: t.title, batch: t.batchName, date: dates.get(t.id)!, student: name, student_id: r.student };
    const paper = qs.get(t.id) ?? [];
    const released = "state" in t ? t.state==="results" : t.resultsPublished && t.phase==="closed";
    marks.push({ ...info, duration_minutes: t.durationMin, questions: paper.length, correct:released?r.correct:null, wrong:released?r.wrong:null, skipped:released?r.skipped:null, score: (r.score ?? 0) / 100, maximum: paper.reduce((n, q) => n + q.marks, 0) / 100,
      rank: r.rank, batch_average: r.average / 100, participants: r.participants });
    if (topics) {
      const response = new Map((responses.get(r.attempt) ?? []).map(v => [v.testQuestionId, v.response]));
      const result = reviewAnswers(paper, response);
      if (questionCounts) for (const [i,answer] of result.review.entries()) {
        const key = paper[i].id;
        const counts = questionCounts.get(key) ?? {test:t.title,batch:t.batchName,question:answer.ord,wrong:0,attempts:0};
        counts.attempts++;
        if (answer.verdict === "wrong") counts.wrong++;
        questionCounts.set(key,counts);
      }
      for (const p of result.topics)
        parts.push({ ...info, subject: p.subject, topic: p.chapter, score: p.obtained / 100, maximum: p.max / 100 });
    }
  }
  return { marks, parts };
}

// Whether the saved response x to question q is right, as the marking does it.
const answeredRight=sql`case when q.type='numeric' then
  abs(replace(x.response->>'value',',','.')::float8-(q.answer->>'value')::float8)<=coalesce((q.answer->>'tolerance')::float8,0)+1e-9
  else (q.answer->'options') @> (x.response->'options') and (x.response->'options') @> (q.answer->'options') end`;

/** Below this many answers a percentage says little: for a whole batch, and for one learner. */
const FEW_BATCH=20, FEW_STUDENT=5;

// Accuracy per topic from released papers only, lowest first: how low it is now, not whether it fell.
export async function topicAccuracy({db,scope,now}:ToolCtx,range:Range,child?:StudentContext):Promise<Row[]> {
  const visible=(child ? (await studentTests(db,child,now)).filter(t=>t.state==="results")
    : (await listTests(db,scope,now)).filter(t=>t.resultsPublished && t.phase==="closed"))
    .filter(t=>!range.batchIds || range.batchIds.includes(t.batchId))
    .filter(t=>(!range.from || todayIST(t.endsAt)>=range.from) && (!range.to || todayIST(t.endsAt)<=range.to));
  const ids=child ? [child.studentId] : range.studentIds;
  const learner=ids ? sql`s.name` : sql`'Whole batch'::text`;
  const rows=execRows<{batch:string;student:string;subject:string;topic:string;answered:number;blank:number;correct:number;tests:number;date:string}>(
    await db.execute(sql`select b.name batch,${learner} student,q.subject_name subject,coalesce(nullif(q.chapter,''),'General') topic,
      count(x.response)::int answered,(count(*)-count(x.response))::int blank,
      count(*) filter(where x.response is not null and ${answeredRight})::int correct,
      count(distinct t.id)::int tests,max((t.ends_at at time zone 'Asia/Kolkata')::date)::text date
      from attempts a join tests t on a.test_id=t.id and a.branch_id=t.branch_id
      join students s on s.id=a.student_id and s.branch_id=a.branch_id join batches b on b.id=t.batch_id
      join test_questions q on q.test_id=a.test_id
      left join attempt_answers x on x.attempt_id=a.id and x.test_question_id=q.id
      where a.submitted_at is not null and t.id in (select jsonb_array_elements_text(${JSON.stringify(visible.map(t=>t.id))}::jsonb)::uuid)
      ${ids ? sql`and a.student_id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid)` : sql``}
      group by 1,2,3,4`));
  const few=ids ? FEW_STUDENT : FEW_BATCH;
  return rows.map(r=>({...r,accuracy:r.answered ? Math.round(1000*r.correct/r.answered)/10 : null,
    note:!r.answered ? "Nobody answered it" : r.answered<few ? "Only "+r.answered+" answers, too few to be sure" :
      r.blank>r.answered ? "Mostly left blank" : ""}))
    .sort((a,b)=>(a.accuracy ?? 101)-(b.accuracy ?? 101) || b.answered-a.answered || a.topic.localeCompare(b.topic));
}

// For staff summaries, aggregate the same submitted attempts as examRows. syncAttempt
// stores only cleanResponse values. A missing answer is skipped, never a negative mark.
export async function scoreFacts({db,scope,now}:ToolCtx,range:Range,topics:boolean,ranked=true) {
  const visible=(await listTests(db,scope,now)).filter(t=>
    (!range.batchIds || range.batchIds.includes(t.batchId)) &&
    (!range.from || todayIST(t.endsAt)>=range.from) && (!range.to || todayIST(t.endsAt)<=range.to));
  const papers = JSON.stringify(visible.map(t=>t.id));
  const selected=range.studentIds ? sql`and student_id in (select jsonb_array_elements_text(${JSON.stringify(range.studentIds)}::jsonb)::uuid)` : sql``;
  const released=sql`t.results_published_at is not null and t.ends_at<=${now.toISOString()}::timestamptz`;
  const source=sql`select a.id attempt_id,a.student_id,s.name student,t.id test_id,t.title test,b.name batch,
    case when ${released} then a.correct end correct, case when ${released} then a.wrong end wrong,
    case when ${released} then a.skipped end skipped,
    (t.ends_at at time zone 'Asia/Kolkata')::date::text date,coalesce(a.score_hundredths,0) points
    from attempts a join tests t on a.test_id=t.id and a.branch_id=t.branch_id
    join students s on s.id=a.student_id and s.branch_id=a.branch_id join batches b on b.id=t.batch_id
    where a.submitted_at is not null and t.id in (select jsonb_array_elements_text(${papers}::jsonb)::uuid)`;
  if(!topics && !ranked) return sql`with maxima as (select test_id,sum(marks)/100.0 maximum from test_questions
    where test_id in (select jsonb_array_elements_text(${papers}::jsonb)::uuid) group by test_id)
    select a.*,points/100.0 score,coalesce(maximum,0) maximum from (${source}) a left join maxima using(test_id) where true ${selected}`;
  if(!topics) return sql`with submitted as (${source}), ranked as (
    select *,points/100.0 score,rank() over(partition by test_id order by points desc) rank,
      round(avg(points) over(partition by test_id))/100.0 batch_average,count(*) over(partition by test_id) participants
    from submitted), maxima as (select test_id,sum(marks)/100.0 maximum from test_questions
      where test_id in (select distinct test_id from submitted) group by test_id)
    select ranked.*,coalesce(maximum,0) maximum from ranked left join maxima using(test_id) where true ${selected}`;
  return sql`with submitted as (${source})
    select a.student_id,a.student,a.test_id,a.test,a.batch,a.date,q.subject_name subject,coalesce(nullif(q.chapter,''),'General') topic,
      sum(q.marks)/100.0 maximum,
      sum(case when x.response is null then 0
        when ${answeredRight}
        then q.marks else -q.negative end)/100.0 score
    from submitted a join test_questions q on q.test_id=a.test_id
    left join attempt_answers x on x.attempt_id=a.attempt_id and x.test_question_id=q.id
    where true ${selected} group by 1,2,3,4,5,6,7,8`;
}
