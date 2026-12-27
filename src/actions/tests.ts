"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db";
import { clientIp, getUser, requirePerm, scopeOf } from "@/lib/auth";
import { AuthzError, toActionError, UserError, type ActionState } from "@/lib/action";
import { limitUser } from "@/lib/rate-limit";
import { parseIstLocal } from "@/lib/money";
import { viewerContext } from "@/server/access";
import { startPractice, writePractice } from "@/server/practice";
import { createQuestion, createTest, importQuestions, publishResults, removeQuestion, removeTest, saveAnswer, setTestPublished, startAttempt, submitAttempt, updateQuestion, updateTest } from "@/server/tests";
import { parseMarks, parseNumber, type QuestionType, type StoredAnswer } from "@/server/tests-core";

const uuid = z.string().uuid();

/** "2026-12-05T18:30" typed in India time -> a real instant. */
function istToDate(v: string): Date {
  const d = parseIstLocal(v);
  if (!d) throw new UserError("Pick a real date and time.");
  return d;
}

// ---------------------------------------------------------------------------------------------
// Staff: question bank
// ---------------------------------------------------------------------------------------------
function parseQuestionForm(fd: FormData) {
  const type = z.enum(["mcq_single", "mcq_multi", "numeric"]).parse(fd.get("type")) as QuestionType;
  const difficulty = z.enum(["easy", "medium", "hard"]).parse(fd.get("difficulty") ?? "medium");
  const options = String(fd.get("options") ?? "")
    .split(/\r?\n/)
    .map((o) => o.trim())
    .filter(Boolean);
  const answerText = String(fd.get("answer") ?? "").trim();
  let answer: StoredAnswer;
  if (type === "numeric") {
    const value = parseNumber(answerText);
    const tol = String(fd.get("tolerance") ?? "").trim();
    const tolerance = tol === "" ? 0 : parseNumber(tol);
    if (value === null) throw new UserError("Enter the numeric answer as a number.");
    if (tolerance === null || tolerance < 0) throw new UserError("Tolerance must be zero or a positive number.");
    answer = { value, tolerance };
  } else {
    const letters = [...new Set(answerText.toUpperCase().match(/[A-F]/g) ?? [])];
    answer = { options: letters.map((l) => "ABCDEF".indexOf(l)).sort((a, b) => a - b) };
  }
  return { subjectId: uuid.parse(fd.get("subjectId")), chapter: String(fd.get("chapter") ?? ""), type, body: String(fd.get("body") ?? ""), options, answer, explanation: String(fd.get("explanation") ?? ""), difficulty };
}

export async function addQuestionAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("tests.manage");
    await createQuestion(await getDb(), scopeOf(u), { branchId: uuid.parse(fd.get("branchId")), ...parseQuestionForm(fd) }, await clientIp());
    revalidatePath("/tests/bank");
    return { ok: true, message: "Question added to the bank." };
  } catch (e) {
    return toActionError(e);
  }
}

/** Edits a bank question; tests already built keep their own copy. */
export async function updateQuestionAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("tests.manage");
    await updateQuestion(await getDb(), scopeOf(u), String(fd.get("id") ?? ""), parseQuestionForm(fd), await clientIp());
    revalidatePath("/tests/bank");
    return { ok: true, message: "Question saved." };
  } catch (e) {
    return toActionError(e);
  }
}

export async function removeQuestionAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("tests.manage");
    await removeQuestion(await getDb(), scopeOf(u), String(fd.get("id")), await clientIp());
    revalidatePath("/tests/bank");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function importQuestionsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("tests.manage");
    limitUser("uploads", u.id, "imports");
    const file = fd.get("file");
    if (!(file instanceof File) || file.size === 0) throw new UserError("Choose the CSV file.");
    const res = await importQuestions(await getDb(), scopeOf(u), { branchId: uuid.parse(fd.get("branchId")), subjectId: uuid.parse(fd.get("subjectId")), csv: await file.text() }, await clientIp());
    if (res.issues.length) return { error: `Nothing was imported. ${res.issues.length} problem(s) found in the file.`, data: res.issues };
    revalidatePath("/tests/bank");
    return { ok: true, message: `${res.imported} questions imported.` };
  } catch (e) {
    return toActionError(e);
  }
}

// ---------------------------------------------------------------------------------------------
// Staff: tests
// ---------------------------------------------------------------------------------------------
function parseTestForm(fd: FormData) {
  const marks = parseMarks(String(fd.get("marks") ?? ""));
  const negative = parseMarks(String(fd.get("negative") || "0"));
  if (marks === null || marks <= 0) throw new UserError("Enter the marks for a right answer, for example 4.");
  if (negative === null) throw new UserError("Enter the marks cut for a wrong answer, for example 1 or 0.25 (0 for none).");
  return {
    batchId: uuid.parse(fd.get("batchId")),
    title: String(fd.get("title") ?? ""),
    startsAt: istToDate(String(fd.get("startsAt") ?? "")),
    endsAt: istToDate(String(fd.get("endsAt") ?? "")),
    durationMin: Number(fd.get("durationMin")),
    marks,
    negative,
    picks: fd.getAll("q").map((questionId) => ({ questionId: String(questionId) })),
  };
}

export async function createTestAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let id = "";
  try {
    const u = await requirePerm("tests.manage");
    const test = await createTest(await getDb(), scopeOf(u), parseTestForm(fd), await clientIp());
    id = test.id;
  } catch (e) {
    return toActionError(e);
  }
  revalidatePath("/tests");
  redirect(`/tests/${id}`);
}

/** Edits a draft test with no attempts (settings and question list). */
export async function updateTestAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let id = "";
  try {
    const u = await requirePerm("tests.manage");
    id = String(fd.get("id") ?? "");
    await updateTest(await getDb(), scopeOf(u), id, parseTestForm(fd), await clientIp());
  } catch (e) {
    return toActionError(e);
  }
  revalidatePath("/tests");
  revalidatePath(`/tests/${id}`);
  redirect(`/tests/${id}`);
}

export async function testPublishAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("tests.manage");
    const id = String(fd.get("id"));
    await setTestPublished(await getDb(), scopeOf(u), id, fd.get("mode") === "publish", await clientIp());
    revalidatePath(`/tests/${id}`);
    revalidatePath("/tests");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function removeTestAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("tests.manage");
    await removeTest(await getDb(), scopeOf(u), String(fd.get("id")), await clientIp());
    revalidatePath("/tests");
    redirect("/tests");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function publishResultsAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("tests.manage");
    const id = String(fd.get("id"));
    await publishResults(await getDb(), scopeOf(u), id, fd.get("mode") === "publish", new Date(), await clientIp());
    revalidatePath(`/tests/${id}`);
    revalidatePath(`/tests/${id}/results`);
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

// ---------------------------------------------------------------------------------------------
// Student: take a test. The student is always the signed-in student; nothing here accepts a student id.
// ---------------------------------------------------------------------------------------------
async function me() {
  const u = await getUser();
  if (!u || u.role !== "student") throw new AuthzError();
  limitUser("student", u.id);
  const ctx = await viewerContext(await getDb(), u);
  if (!ctx) throw new AuthzError();
  return ctx;
}

export async function startAttemptAction(fd: FormData) {
  const testId = String(fd.get("testId"));
  try {
    await startAttempt(await getDb(), await me(), testId);
  } catch (e) {
    if (!(e instanceof UserError) && !(e instanceof AuthzError)) throw e;
  }
  redirect(`/learn/tests/${encodeURIComponent(testId)}`);
}

export async function startPracticeAction(fd: FormData): Promise<ActionState> {
  try {
    const testId = uuid.parse(fd.get("testId"));
    const id = await startPractice(await getDb(), await me(), testId, new Date(), fd.get("mode") === "mistakes");
    redirect(`/learn/tests/${testId}?attempt=${id}`);
  } catch (e) {
    return toActionError(e);
  }
}

const timings = z.record(uuid, z.number().int().nonnegative());

/** Autosave of one answer; `raw` is {options:[...]} or {value:"..."} or null to clear. */
export async function saveAnswerAction(attemptId: string, testQuestionId: string, raw: unknown, times: Record<string, number>, practice: boolean): Promise<{ ok: boolean; error?: string }> {
  try {
    if (practice) await writePractice(await getDb(), await me(), attemptId, { [testQuestionId]: raw }, timings.parse(times), false);
    else await saveAnswer(await getDb(), await me(), attemptId, testQuestionId, raw, new Date(), timings.parse(times));
    return { ok: true };
  } catch (e) {
    if (e instanceof UserError || e instanceof AuthzError) return { ok: false, error: e.message };
    console.error("autosave failed:", (e as Error)?.name);
    return { ok: false, error: "Could not save." };
  }
}

export async function submitAttemptAction(attemptId: string, answers: Record<string, unknown>, times: Record<string, number>, practice: boolean): Promise<{ ok: boolean; error?: string }> {
  try {
    if (practice) await writePractice(await getDb(), await me(), attemptId, answers, timings.parse(times), true);
    else await submitAttempt(await getDb(), await me(), attemptId, answers, new Date(), timings.parse(times));
    return { ok: true };
  } catch (e) {
    if (e instanceof UserError || e instanceof AuthzError) return { ok: false, error: e.message };
    console.error("submit failed:", (e as Error)?.name);
    return { ok: false, error: "Could not submit." };
  }
}
