import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { attemptAnswers, attempts, students, testQuestions, tests } from "@/db/schema";
import { todayIST } from "@/lib/money";
import type { StudentContext } from "../../../access";
import { branchCond } from "../../../scope";
import { listTests, reviewAnswers, studentTests } from "../../../tests";
import type { ToolCtx } from "../tools";
import type { Range, Row } from "./base";

// Reuse the visible papers already selected for this teacher. No student rows cross the driver.
export async function teacherScores({ db, scope }: ToolCtx, papers: Row[]) {
  const ids = papers.map(p => String(p.test_id));
  const a = attempts, q = testQuestions;
  const maxima = db.select({ id: q.testId, marks: sql<number>`sum(${q.marks})`.as("marks") })
    .from(q).where(inArray(q.testId, ids)).groupBy(q.testId).as("maxima");
  const rows = await db.select({ id: a.batchId, attempts: sql<number>`count(*)::int`,
    average: sql<number>`round(avg(coalesce(${a.scoreHundredths},0))/100,1)::float8`,
    maximum: sql<number>`round(avg(${maxima.marks})/100,1)::float8`,
    percent: sql<number>`round(100.0*sum(coalesce(${a.scoreHundredths},0))/nullif(sum(${maxima.marks}),0),1)::float8` })
    .from(a).leftJoin(maxima, eq(maxima.id, a.testId)).where(and(inArray(a.testId, ids),
      branchCond(scope, a.branchId), isNotNull(a.submittedAt))).groupBy(a.batchId);
  return rows.map(({ id, ...r }) => ({ ...r, batch: papers.find(p => p.batch_id === id)!.batch }));
}

// Rank the whole paper before selecting a student. Load only the selected attempts' answers.
export async function examRows({ db, scope, now }: ToolCtx, range: Range, child?: StudentContext, topics = true, releasedOnly = false) {
  const list = child ? (await studentTests(db, child, now)).filter(t => t.state === "results") : (await listTests(db, scope, now)).filter(t => !releasedOnly || (t.resultsPublished && t.phase === "closed"));
  const visible = list.filter(t => (!range.batchIds || range.batchIds.includes(t.batchId)) &&
    (!range.from || todayIST(t.endsAt) >= range.from) && (!range.to || todayIST(t.endsAt) <= range.to));
  const ids = child ? [child.studentId] : range.studentIds;
  const a = attempts;
  const papers = new Map(visible.map(t => [t.id, t]));
  const ranked = db.select({ attempt: a.id, student: a.studentId, test: a.testId, score: a.scoreHundredths,
    rank: sql<number>`(rank() over (partition by ${a.testId} order by coalesce(${a.scoreHundredths},0) desc))::int`.as("position"),
    average: sql<number>`round(avg(coalesce(${a.scoreHundredths},0)) over (partition by ${a.testId}))::int`.as("average"),
    participants: sql<number>`(count(*) over (partition by ${a.testId}))::int`.as("participants") })
    .from(a).innerJoin(tests, eq(a.testId, tests.id)).where(and(inArray(a.testId, [...papers.keys()]), isNotNull(a.submittedAt),
      branchCond(scope, a.branchId), range.teacherId ? eq(tests.createdBy, range.teacherId) : undefined,
      ids ? sql`${a.testId} in (select test_id from attempts own where own.student_id in (${ids.length ? sql.join(ids.map(id => sql`${id}::uuid`), sql`,`) : sql`null`}) and own.submitted_at is not null)` : undefined)).as("ranked");
  const selected = await db.select({ r: { attempt: ranked.attempt, student: ranked.student, test: ranked.test,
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
    const info = { test_id: t.id, test: t.title, batch: t.batchName, date: dates.get(t.id)!, student: name, student_id: r.student };
    const paper = qs.get(t.id) ?? [];
    marks.push({ ...info, score: (r.score ?? 0) / 100, maximum: paper.reduce((n, q) => n + q.marks, 0) / 100,
      rank: r.rank, batch_average: r.average / 100, participants: r.participants });
    if (topics) {
      const response = new Map((responses.get(r.attempt) ?? []).map(v => [v.testQuestionId, v.response]));
      for (const p of reviewAnswers(paper, response).topics)
        parts.push({ ...info, subject: p.subject, topic: p.chapter, score: p.obtained / 100, maximum: p.max / 100 });
    }
  }
  return { marks, parts };
}
