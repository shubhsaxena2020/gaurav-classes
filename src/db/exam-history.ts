import { and, eq, lt } from "drizzle-orm";
import { addDays, receiptLabel, splitAmount } from "@/lib/money";
import { computeFee, recordPayment, refundPayment } from "@/server/fees";
import { seedMonthly, saveSheet } from "@/server/attendance";
import { ensureOccurrences } from "@/server/occurrences";
import { scoreAttempt } from "@/server/tests-core";
import { rebuildCollectionsDaily, rebuildTestStats } from "@/server/summaries";
import { makeScope } from "@/server/scope";
import type { DB } from "./index";
import * as s from "./schema";
import { branchId, courses, desk, enrolmentId, examId, groupIndex, groups, paperId, studentId, teachers } from "./exam-config";
import { bank } from "./exam-questions";

const scope = makeScope({ ...desk, branchIds: [branchId] });
const groupOf = (i: number) => groups[groupIndex(i)];

// History is imported in batches inside the empty-database transaction. Rebuild summaries
// with the same server routines as a backfill, then add today's activity through the write paths.
export async function seedHistory(db: DB, today: string, joined: number[], plans: { id: string; totalPaise: number; instalments: number; gapDays: number }[]) {
  const day = (offset: number) => addDays(today, offset);
  const enrolments = joined.map((start, i) => {
    const g = groupOf(i);
    const plan = plans[g.course];
    const { totalPaise } = computeFee(plan.totalPaise, 0, 0);
    return { id: enrolmentId(i), studentId: studentId(i), branchId, batchId: g.id, joinedOn: day(start),
      feePlanId: plan.id, baseFeePaise: plan.totalPaise, totalFeePaise: totalPaise, createdAt: new Date(day(start) + "T09:00:00+05:30") };
  });
  await db.insert(s.enrolments).values(enrolments);
  const payments: (typeof s.payments.$inferInsert)[] = [];
  const instalments = enrolments.flatMap((e, i) => {
    const plan = plans[groupOf(i).course];
    let balance = e.totalFeePaise;
    return splitAmount(balance, plan.instalments).map((amountPaise, j) => {
      const due = joined[i] + j * plan.gapDays;
      const received = due - (j ? i % 6 : 0);
      if (received < 0 && (j === 0 || (i % 7 !== 0 && (j === 1 || i % 4 !== 0)))) {
        balance -= amountPaise;
        const mode = (["upi", "cash", "upi", "bank", "cash"] as const)[(i + j) % 5];
        payments.push({ branchId, studentId: e.studentId, enrolmentId: e.id, amountPaise, mode, receivedOn: day(received),
          receiptNo: 0, issuedBranchId: branchId, issuedPrefix: "GC", issuedFeePaise: e.totalFeePaise, issuedBalancePaise: balance,
          receivedBy: desk.id, receivedByName: desk.name, createdAt: new Date(day(received) + "T12:00:00+05:30") });
      }
      return { branchId, enrolmentId: e.id, seq: j + 1, dueOn: day(due), amountPaise };
    });
  });
  await db.insert(s.feeInstalments).values(instalments);
  payments.sort((a, b) => a.receivedOn.localeCompare(b.receivedOn));
  const issued = await db.insert(s.payments).values(payments.map((p, i) => ({ ...p, receiptNo: i + 1, issuedNo: i + 1, issuedLabel: receiptLabel("GC", i + 1) }))).returning({ id: s.payments.id, enrolment: s.payments.enrolmentId });
  await db.insert(s.branchCounters).values({ branchId, kind: "receipt", value: payments.length });
  await rebuildCollectionsDaily(db);
  await refundPayment(db, scope, { paymentId: issued.find(p => p.enrolment === enrolmentId(7))!.id,
    refundedOn: day(-5), amountPaise: 20000, reason: "Sample · part payment corrected at the desk" });
  for (const i of [0, 4, 7]) {
    const p = await recordPayment(db, scope, { enrolmentId: enrolmentId(i), amountPaise: 100000, mode: i ? "cash" : "upi" });
    const elapsed = Date.now() - Date.parse(today + "T00:00:00+05:30");
    await db.update(s.payments).set({ createdAt: new Date(Date.now() - Math.min(elapsed * 0.8, (52 - 6 * i) * 60000)) }).where(eq(s.payments.id, p.id));
  }

  // Repeatable variation without a dependency or a different world on every cold start.
  let state = 27;
  const random = () => ((state = state * 16807 % 2147483647) / 2147483647);
  await ensureOccurrences(db, { from: day(-90), to: day(-31) });
  await ensureOccurrences(db, { from: day(-30), to: day(28) });
  const occ = s.timetableOccurrences;
  const past = await db.update(occ).set({ status: "completed" }).where(and(eq(occ.branchId, branchId), lt(occ.date, today))).returning();
  const sheets: (typeof s.attendanceSheets.$inferInsert)[] = [];
  const exceptions: (typeof s.attendanceExceptions.$inferInsert)[] = [];
  const feedback: (typeof s.sessionFeedback.$inferInsert)[] = [];
  for (const o of past.sort((a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin)) {
    const teacher = teachers.find(t => t.id === o.teacherId)!;
    const sheetId = examId(6000 + sheets.length);
    const createdAt = new Date(new Date(o.date + "T00:00:00+05:30").getTime() + o.endMin * 60000);
    let rosterSize = 0;
    joined.forEach((_, i) => {
      if (groupOf(i).id !== o.batchId || enrolments[i].joinedOn > o.date) return;
      rosterSize++;
      const roll = random();
      if (roll < (i % 9 === 8 ? 0.42 : 0.06 + (i % 5) * 0.025)) exceptions.push({ sheetId, studentId: studentId(i), code: "absent" });
      else if (roll > 0.94) exceptions.push({ sheetId, studentId: studentId(i), code: "late" });
      else if (o.date >= day(-14) && roll > 0.81) feedback.push({ branchId, batchId: o.batchId, sheetId, teacherId: teacher.id, subject: o.subject, studentId: studentId(i), rating: roll > 0.86 ? 5 : 4, createdAt });
    });
    sheets.push({ id: sheetId, branchId, batchId: o.batchId, occurrenceId: o.id, sheetDate: o.date, rosterSize, createdAt, updatedAt: createdAt, markedBy: teacher.id, markedByName: teacher.name });
  }
  await db.insert(s.attendanceSheets).values(sheets);
  await db.insert(s.attendanceExceptions).values(exceptions);
  await db.insert(s.sessionFeedback).values(feedback);
  await seedMonthly(db, branchId);
  const minutes = (Date.now() - Date.parse(today + "T00:00:00+05:30")) / 60000;
  if (minutes >= groups[0].startMin + 90) await saveSheet(db, scope, groups[0].id, today, { absentIds: [studentId(10)], lateIds: [studentId(20)] });
  await seedPapers(db, joined, day, random);
}

async function seedPapers(db: DB, joined: number[], day: (offset: number) => string, random: () => number) {
  await db.insert(s.questions).values(bank.map<typeof s.questions.$inferInsert>(({ subject, ...q }, i) => ({
    ...q, id: examId(700 + i), branchId, subjectId: examId(500 + courses[0].subjects.indexOf(subject)),
    difficulty: i % 3 ? "medium" : "easy", createdBy: teachers[Math.floor(i / 4)].id,
  })));
  const papers: (typeof s.tests.$inferInsert)[] = [];
  const questions: (typeof s.testQuestions.$inferInsert)[] = [];
  const attempts: (typeof s.attempts.$inferInsert)[] = [];
  const answers: (typeof s.attemptAnswers.$inferInsert)[] = [];
  const practice: (typeof s.practiceRuns.$inferInsert)[] = [];
  groups.forEach((g, b) => {
    const batchId = g.id;
    const course = courses[g.course];
    [-20, -6, 0].forEach((offset, round) => {
      const testId = paperId(b, round);
      const startsAt = new Date(day(offset || -1) + "T00:00:00+05:30");
      const endsAt = new Date(day(offset ? offset + 1 : 7) + "T00:00:00+05:30");
      papers.push({ id: testId, branchId, batchId, status: "published", startsAt, endsAt, durationMin: 10, createdAt: new Date(day(offset - 2)),
        title: course.name + [" · Foundation check", " · Accuracy drill", " · Timed practice"][round], resultsPublishedAt: offset ? endsAt : null, createdBy: teachers[g.course === 6 ? 2 : 0].id });
      const qs = bank.flatMap(({ subject, ...q }, j) => {
        if (!course.subjects.includes(subject) || Math.min(j % 4, 2) !== round) return [];
        return [{ ...q, id: examId(10000 + b * 100 + j), testId, branchId, questionId: examId(700 + j), subjectName: subject, marks: 200, negative: 50 }];
      });
      questions.push(...qs.map((q, i) => ({ ...q, ord: i + 1 })));
      joined.forEach((start, i) => {
        if (!offset && (!i || i >= 40 + (b * 17) % 60)) return;
        if (start > offset || groupOf(i).id !== batchId || (i && random() < 0.08)) return;
        const attemptId = examId(20000 + attempts.length);
        const startedAt = new Date(+startsAt + (480 + i) * 60000);
        const responses = new Map<string, unknown>();
        const skill = 0.35 + (i * 17 % 23) / 40 + round * 0.08;
        for (const q of qs) {
          // The featured learner improves from two to three right, still missing GK.
          if (i && random() < 0.06) continue;
          const correct = i ? random() < skill : q.subjectName === "Maths" || q.subjectName === "English" || (round && q.subjectName === "Reasoning");
          const response = { options: [(q.answer.options[0] + (correct ? 0 : 1 + Math.floor(random() * 3))) % 4] };
          responses.set(q.id, response);
          answers.push({ attemptId, testQuestionId: q.id, branchId, response, updatedAt: new Date(+startedAt + 90000) });
        }
        const { correct, wrong, skipped, score } = scoreAttempt(qs, responses);
        const duration = Math.floor(150000 + random() * 400000);
        const weights = qs.map((_, k) => 3 + (i + k * 3) % 7);
        const total = weights.reduce((a, b) => a + b, 0);
        const elapsedMs = Object.fromEntries(qs.map((q, k) => [q.id, Math.floor(duration * weights[k] / total)]));
        attempts.push({ id: attemptId, testId, studentId: studentId(i), batchId, branchId, startedAt, deadlineAt: new Date(+startedAt + 600000),
          submittedAt: new Date(+startedAt + duration), elapsedMs, scoreHundredths: score, correct, wrong, skipped });
        if (!i && !b && round === 0) {
          const start = +endsAt + 86400000;
          practice.push({ id: examId(40001), attemptId, branchId, startedAt: new Date(start), deadlineAt: new Date(start + 600000),
            submittedAt: new Date(start + 260000), elapsedMs: Object.fromEntries(qs.map((q, k) => [q.id, [50000, 72000, 98000, 40000][k]])),
            responses: Object.fromEntries(qs.map(q => [q.id, q.subjectName === "English" ? null : q.answer])) });
        }
      });
    });
  });
  await db.insert(s.tests).values(papers);
  await db.insert(s.testQuestions).values(questions);
  await db.insert(s.attempts).values(attempts);
  await db.insert(s.attemptAnswers).values(answers);
  if (practice.length) await db.insert(s.practiceRuns).values(practice);
  await rebuildTestStats(db);
}
