import { and, asc, eq, isNull, lte } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, boardReviews, liveClasses, liveMessages, testQuestions, tests } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import type { Stroke } from "@/lib/live";
import { can } from "@/lib/permissions";
import { isUuid, workableBatchFilter } from "./access";
import type { Room } from "./live-classes";
import { assertBranch, type Scope } from "./scope";
import { testResults } from "./tests";

type Result = Awaited<ReturnType<typeof testResults>>;

export function reviewPriorities(result: Pick<Result, "questions" | "rows">) {
  const missed = result.questions.filter(q => q.wrong > 0).sort((a, b) => b.wrong - a.wrong || a.ord - b.ord).slice(0, 5);
  const attention = result.rows.filter(r => r.wrong + r.skipped > 0)
    .sort((a, b) => a.score - b.score || b.wrong - a.wrong || a.name.localeCompare(b.name) || a.studentId.localeCompare(b.studentId))
    .slice(0, 5);
  return { missed, attention };
}

export async function boardPlan(db: DB, scope: Scope, batchId: string) {
  if (!isUuid(batchId) || !can(scope.role, "live.host")) throw new AuthzError();
  const [row] = await db.select({
    nextId: liveClasses.id, nextTitle: liveClasses.title, when: liveClasses.plannedAt,
    questionId: testQuestions.id, ord: testQuestions.ord, title: tests.title,
  }).from(batches)
    .leftJoin(liveClasses, and(eq(liveClasses.branchId, batches.branchId), eq(liveClasses.batchId, batches.id),
      eq(liveClasses.source, "board"), isNull(liveClasses.startedAt), isNull(liveClasses.endedAt)))
    .leftJoin(boardReviews, and(eq(boardReviews.batchId, batches.id), eq(boardReviews.branchId, batches.branchId)))
    .leftJoin(testQuestions, eq(testQuestions.id, boardReviews.testQuestionId))
    .leftJoin(tests, and(eq(tests.id, testQuestions.testId), eq(tests.batchId, batches.id)))
    .where(and(eq(batches.id, batchId), workableBatchFilter(scope))).orderBy(asc(liveClasses.plannedAt)).limit(1);
  if (!row) throw new AuthzError();
  return {
    next: row.nextId ? { id: row.nextId, title: row.nextTitle!, when: row.when! } : undefined,
    queued: row.questionId && row.title !== null ? { id: row.questionId, ord: row.ord!, title: row.title } : undefined,
  };
}

/** The client chooses a snapshot id. The server derives the batch and the text, and checks the official results. */
export async function queueBoardReview(db: DB, scope: Scope, testId: string, questionId: string) {
  if (!can(scope.role, "live.host") || !isUuid(questionId)) throw new AuthzError();
  const result = await testResults(db, scope, testId);
  const { test, batch } = result;
  if (!batch.active || !test.resultsPublishedAt || test.resultsPublishedAt > new Date() || test.endsAt > new Date() || test.status !== "published") {
    throw new UserError("Release results before sharing a question.");
  }
  if (!reviewPriorities(result).missed.some(q => q.id === questionId)) throw new UserError("Choose a missed question from this test.");
  await db.transaction(async tx => {
    await tx.insert(boardReviews).values({ batchId: batch.id, branchId: batch.branchId, testQuestionId: questionId })
      .onConflictDoUpdate({ target: boardReviews.batchId, set: { testQuestionId: questionId } });
    await audit(tx as unknown as DB, { branchId: batch.branchId, userId: scope.userId, action: "test.board_queue",
      entity: "test", entityId: testId, details: { questionId, batchId: batch.id } });
  });
}

// The board is 1200 × 675. Wrap unbroken words too, and leave working space on short questions.
export function questionStrokes(q: { ord: number; body: string; options: unknown }) {
  const lines: string[] = [];
  for (const text of [q.body, ...(q.options as string[]).map((o, i) => String.fromCharCode(65 + i) + ". " + o)]) {
    let line = "";
    for (const word of text.trim().split(/\s+/).flatMap(w => w.match(/.{1,44}/gu) ?? [])) {
      if (line && line.length + word.length >= 44) { lines.push(line); line = ""; }
      line = line ? line + " " + word : word;
    }
    if (line) lines.push(line);
  }
  const marks: Stroke[] = [];
  const pages = Math.ceil(lines.length / 10);
  for (let page = 1; page <= pages; page++) {
    marks.push({ tool: "text", ink: "#c62828", page, points: [48, 66],
      text: "Test review · Q" + q.ord + (pages > 1 ? " · " + page + "/" + pages : "") });
    lines.slice((page - 1) * 10, page * 10).forEach((text, i) => {
      marks.push({ tool: "text", ink: "#1a1a1d", page, points: [48, 136 + i * 55], text });
    });
  }
  if (pages > 1) marks.push({ tool: "page", ink: "#1a1a1d", page: 1, points: [0, 0] });
  return marks;
}

/** Called in the start transaction. DELETE RETURNING gives a single board the pending question, even on concurrent starts. */
export async function placeBoardReview(tx: DB, scope: Scope, room: Room) {
  assertBranch(scope, room.branchId);
  if (!can(scope.role, "live.host") || room.source !== "board") throw new AuthzError();
  const [pending] = await tx.delete(boardReviews).where(and(eq(boardReviews.batchId, room.batchId), eq(boardReviews.branchId, room.branchId))).returning();
  if (!pending) return;
  const now = new Date();
  const [q] = await tx.select({ ord: testQuestions.ord, body: testQuestions.body, options: testQuestions.options })
    .from(testQuestions).innerJoin(tests, eq(tests.id, testQuestions.testId))
    .where(and(eq(testQuestions.id, pending.testQuestionId), eq(testQuestions.branchId, room.branchId),
      eq(tests.batchId, room.batchId), eq(tests.branchId, room.branchId), eq(tests.status, "published"), isNull(tests.deletedAt),
      lte(tests.endsAt, now), lte(tests.resultsPublishedAt, now)));
  if (!q) return;
  await tx.insert(liveMessages).values(questionStrokes(q).map(body => ({
    branchId: room.branchId, classId: room.id, userId: scope.userId, kind: "stroke", body,
  })));
  await audit(tx, { branchId: room.branchId, userId: scope.userId, action: "live.test_review", entity: "live_class",
    entityId: room.id, details: { questionId: pending.testQuestionId } });
}
