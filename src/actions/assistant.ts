"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { updatePreference } from "@/server/ai/agent/preferences";
import { getDb } from "@/db";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { toActionError, type ActionState } from "@/lib/action";
import { UserError } from "@/lib/errors";
import { limitUser } from "@/lib/rate-limit";
import { pastChats, switchChat } from "@/server/ai/agent/memory";
import { studyGuard } from "@/server/ai/agent/study";
import { assistantContext } from "@/server/ai/agent/request";
import { chatHistory, clearHistory, runTurn, type ChatCard, type TurnCard } from "@/server/ai/agent/loop";
import { cancelPending, confirmPending, type PendingCard } from "@/server/ai/agent/pending";
import { kickDrain } from "@/server/kick";
import { finishLiveAction } from "@/server/live-changes";
import { addSourceDocument, removeSourceDoc } from "@/server/ai/testgen/bank";
import { generateTest, GenerateParams } from "@/server/ai/testgen/generate";
import { editQuestion, markReviewed } from "@/server/ai/testgen/review";
import { searchProviderFromEnv } from "@/server/ai/testgen/web";
import { parseNumber } from "@/server/tests-core";

export type AssistantReply = { text: string; cards: ChatCard[]; offline?: boolean; error?: string };
export type ConfirmReply = { ok: boolean; message?: string; link?: { href: string; label: string }; error?: string; /** the card rebuilt from the live state, when what it showed changed */ refreshed?: PendingCard };

// The original action's client can only render result tables, choices and confirmations, including on reload.
function legacyCard(c: TurnCard): ChatCard {
  if (c.type === "chart") return { type: "result", title: c.title, text: c.note, columns: ["Period", ...c.series.map(s => s.name)], rows: c.labels.map((l, i) => [l, ...c.series.map(s => String(s.values[i]))]) };
  if (c.type === "report") return { type: "result", title: c.title, rows: c.stats.map(s => [s.label, s.value]) };
  if (c.type === "paper" || c.type === "link" || c.type === "file") return { type: "result", title: c.title, text: c.href };
  if (c.type === "sources") return { type: "result", title: "Sources", rows: c.items.map(s => [s.title, s.url]) };
  return c;
}

/** One message to the assistant. Never throws to the client: failures come back as text. */
export async function sendAssistantMessage(text: string): Promise<AssistantReply> {
  try {
    const r = await runTurn({ ...await assistantContext(), historyCard: legacyCard }, String(text ?? ""));
    return { ...r, cards: r.cards.map(legacyCard) };
  } catch (e) {
    const err = toActionError(e).error ?? "Something went wrong.";
    return { text: err, cards: [], error: err };
  }
}

/** The person pressed Confirm on a preview card. */
export async function confirmAssistantAction(id: string, omit?: number[]): Promise<ConfirmReply> {
  try {
    const u = await requirePerm("assistant.use");
    const out = await confirmPending(await getDb(), scopeOf(u), String(id), { ip: await clientIp(), omit });
    if (!out.ok) return { ok: false, error: out.error, refreshed: out.refreshed };
    if (!out.replayed && out.result.link?.href.startsWith("/classes/")) await finishLiveAction(await getDb(), scopeOf(u), out.result, String(id));
    for (const p of ["/students", "/batches", "/attendance", "/announcements", "/tests", "/dashboard", "/admissions", "/homework", "/timetable", "/classes", "/inbox", "/study"]) revalidatePath(p);
    revalidatePath("/assistant");
    revalidatePath("/fees", "layout");
    revalidatePath("/content", "layout");
    revalidatePath("/learn", "layout");
    for (const path of ["/staff", "/programmes", "/approvals", "/requests", "/remarks", "/syllabus", "/orders", "/store", "/contacts", "/calendar", "/progress"]) revalidatePath(path, "layout");
    if (out.result.kick) {
      try {
        kickDrain();
      } catch {
        /* the daily job picks it up */
      }
    }
    return { ok: true, message: out.result.message, link: out.result.link };
  } catch (e) {
    return { ok: false, error: toActionError(e).error ?? "Something went wrong." };
  }
}

export async function forgetPreferenceAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("assistant.use");
    await updatePreference(await getDb(),scopeOf(u),z.string().min(1).max(300).parse(fd.get("fact")),true);
    revalidatePath("/assistant");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function cancelAssistantAction(id: string): Promise<{ ok: boolean }> {
  try {
    const u = await requirePerm("assistant.use");
    return { ok: await cancelPending(await getDb(), scopeOf(u), String(id)) };
  } catch {
    return { ok: false };
  }
}

async function historyContext() {
  const ctx = await assistantContext();
  const family = ctx.scope.role === "student" || ctx.scope.role === "parent";
  const view = family ? await studyGuard(ctx, ctx.child, "", []) : undefined;
  if (view?.blocked) throw new UserError(view.blocked);
  return { db: ctx.db, userId: ctx.scope.userId, child: view?.student.studentId };
}

export async function assistantHistoryAction() {
  const { db, userId, child } = await historyContext();
  const rows = await chatHistory(db, userId, 96, child);
  return rows.map(({ id, role, content, cards, suggestions }) => ({ id, role, content, cards, suggestions }));
}

export async function pastChatsAction() {
  const { db, userId, child } = await historyContext();
  return pastChats(db, userId, child);
}

export async function switchChatAction(target?: string) {
  const { db, userId, child } = await historyContext();
  await switchChat(db, userId, child, target);
}

export async function clearAssistantHistoryAction(): Promise<{ ok: boolean }> {
  try {
    const u = await requirePerm("assistant.use");
    await clearHistory(await getDb(), u.id);
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

// ---------------------------------------------------------------------------------------------
// Test generator page
// ---------------------------------------------------------------------------------------------
const uuid = z.string().uuid();

export async function addSourceAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("tests.manage");
    limitUser("uploads", u.id, "uploads");
    const file = fd.get("file");
    const text = String(fd.get("text") ?? "");
    if (!(file instanceof File && file.size > 0) && !text.trim()) throw new UserError("Choose a PDF or paste the paper text.");
    const yr = Number(fd.get("year"));
    const res = await addSourceDocument(
      await getDb(),
      scopeOf(u),
      { branchId: uuid.parse(fd.get("branchId")), title: String(fd.get("title") ?? ""), kind: z.enum(["past_paper", "notes"]).catch("past_paper").parse(fd.get("kind")), exam: String(fd.get("exam") ?? ""), year: Number.isInteger(yr) && yr > 0 ? yr : null, subjectName: String(fd.get("subject") ?? ""), file: file instanceof File && file.size > 0 ? { bytes: Buffer.from(await file.arrayBuffer()), name: file.name } : undefined, text: file instanceof File && file.size > 0 ? undefined : text },
      await clientIp(),
    );
    revalidatePath("/tests/generator");
    return res.status === "ready" ? { ok: true, message: res.message } : { error: res.message };
  } catch (e) {
    return toActionError(e);
  }
}

export async function removeSourceAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("tests.manage");
    await removeSourceDoc(await getDb(), scopeOf(u), String(fd.get("id")), await clientIp());
    revalidatePath("/tests/generator");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

/** Builds a draft test, then opens its review page. Takes a minute or two with a real model. */
export async function generateTestAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let dest = "";
  try {
    const u = await requirePerm("tests.manage");
    limitUser("assistant", u.id, "test generation");
    const num = (k: string) => {
      const v = String(fd.get(k) ?? "").trim();
      return v === "" ? undefined : parseNumber(v) ?? undefined;
    };
    const mix = ["mixEasy", "mixMedium", "mixHard"].map(num);
    const params = GenerateParams.parse({
      batchId: String(fd.get("batchId") ?? ""),
      title: String(fd.get("title") ?? ""),
      exam: String(fd.get("exam") ?? ""),
      subject: String(fd.get("subject") ?? ""),
      count: num("count") ?? 20,
      difficulty: String(fd.get("difficulty") ?? "mixed"),
      mix: mix.every((m) => m !== undefined) ? { easy: mix[0], medium: mix[1], hard: mix[2] } : undefined,
      marks: num("marks") ?? 1,
      negative: num("negative") ?? 0,
      durationMin: num("durationMin"),
      instructions: String(fd.get("instructions") ?? ""),
      useWeb: fd.get("useWeb") === "1",
      workId: String(fd.get("workId") ?? "") || undefined,
    });
    const r = await generateTest({ db: await getDb(), scope: scopeOf(u), ip: await clientIp(), search: searchProviderFromEnv() }, params);
    revalidatePath("/tests");
    dest = `/tests/generator/${r.testId}`;
  } catch (e) {
    return toActionError(e);
  }
  redirect(dest);
}

export async function markReviewedAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("tests.manage");
    const testId = String(fd.get("testId"));
    await markReviewed(await getDb(), scopeOf(u), testId, String(fd.get("id")), await clientIp());
    revalidatePath(`/tests/generator/${testId}`);
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function editGeneratedQuestionAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("tests.manage");
    const testId = String(fd.get("testId"));
    const type = z.enum(["mcq_single", "numeric"]).parse(fd.get("type"));
    const options = String(fd.get("options") ?? "").split(/\r?\n/).map((o) => o.trim()).filter(Boolean);
    const answerText = String(fd.get("answer") ?? "").trim();
    let answer;
    if (type === "numeric") {
      const value = parseNumber(answerText);
      if (value === null) throw new UserError("Enter the numeric answer as a number.");
      answer = { value, tolerance: parseNumber(String(fd.get("tolerance") || "0")) ?? 0 };
    } else {
      const letter = (answerText.toUpperCase().match(/[A-F]/) ?? [])[0];
      if (!letter) throw new UserError("Enter the correct option letter, for example B.");
      answer = { options: ["ABCDEF".indexOf(letter)] };
    }
    await editQuestion(await getDb(), scopeOf(u), testId, String(fd.get("id")), { type, body: String(fd.get("body") ?? ""), options, answer, explanation: String(fd.get("explanation") ?? "") }, await clientIp());
    revalidatePath(`/tests/generator/${testId}`);
    return { ok: true, message: "Saved. The question is now marked as reviewed." };
  } catch (e) {
    return toActionError(e);
  }
}
