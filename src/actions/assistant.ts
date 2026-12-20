"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { branches } from "@/db/schema";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { toActionError, type ActionState } from "@/lib/action";
import { UserError } from "@/lib/errors";
import { limitUser } from "@/lib/rate-limit";
import { branchCond } from "@/server/scope";
import { chatHistory, clearHistory, runTurn, type ChatCard } from "@/server/ai/agent/loop";
import { cancelPending, confirmPending, type PendingCard } from "@/server/ai/agent/pending";
import { kickDrain } from "@/server/kick";
import { addSourceDocument, removeSourceDoc } from "@/server/ai/testgen/bank";
import { generateTest, GenerateParams } from "@/server/ai/testgen/generate";
import { editQuestion, markReviewed } from "@/server/ai/testgen/review";
import { searchProviderFromEnv } from "@/server/ai/testgen/web";
import { parseNumber } from "@/server/tests-core";

export type AssistantReply = { text: string; cards: ChatCard[]; offline?: boolean; error?: string; /** the choice pressed is no longer live */ stale?: boolean };
export type ConfirmReply = { ok: boolean; message?: string; link?: { href: string; label: string }; error?: string; /** the card rebuilt from the live state, when what it showed changed */ refreshed?: PendingCard };

/** One message to the assistant. Never throws to the client: failures come back as text. */
export async function sendAssistantMessage(text: string): Promise<AssistantReply> {
  try {
    const u = await requirePerm("assistant.use");
    limitUser("assistant", u.id, "assistant messages");
    const db = await getDb();
    const scope = scopeOf(u);
    const names = await db.select({ name: branches.name }).from(branches).where(and(branchCond(scope, branches.id), eq(branches.active, true))).orderBy(asc(branches.name));
    return await runTurn({ db, scope, ip: await clientIp(), branchNames: names.length ? names.map((n) => n.name) : "none" }, String(text ?? ""));
  } catch (e) {
    const err = toActionError(e).error ?? "Something went wrong.";
    return { text: err, cards: [], error: err };
  }
}

/**
 * The person pressed one of the answer buttons of a question. The button carries the opaque id the server issued with the question and a position; the
 * text of the option and where it came from are read from what the server stored, never from the client.
 */
export async function sendAssistantChoice(choiceId: string, index: number): Promise<AssistantReply> {
  try {
    const u = await requirePerm("assistant.use");
    limitUser("assistant", u.id, "assistant messages");
    const db = await getDb();
    const scope = scopeOf(u);
    const names = await db.select({ name: branches.name }).from(branches).where(and(branchCond(scope, branches.id), eq(branches.active, true))).orderBy(asc(branches.name));
    return await runTurn({ db, scope, ip: await clientIp(), branchNames: names.length ? names.map((n) => n.name) : "none" }, "", { id: String(choiceId ?? ""), index: Number(index) });
  } catch (e) {
    const err = toActionError(e).error ?? "Something went wrong.";
    return { text: err, cards: [], error: err };
  }
}

/** The person pressed Confirm on a preview card. `rev` is the revision of the card they are looking at: a card that has been refreshed since only gets the current card back. */
export async function confirmAssistantAction(id: string, rev: string): Promise<ConfirmReply> {
  try {
    const u = await requirePerm("assistant.use");
    const out = await confirmPending(await getDb(), scopeOf(u), String(id), { rev: String(rev ?? ""), ip: await clientIp() });
    if (!out.ok) return { ok: false, error: out.error, refreshed: out.refreshed, link: out.link };
    for (const p of ["/students", "/batches", "/attendance", "/announcements", "/tests", "/dashboard"]) revalidatePath(p);
    revalidatePath("/fees", "layout");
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

export async function cancelAssistantAction(id: string): Promise<{ ok: boolean }> {
  try {
    const u = await requirePerm("assistant.use");
    return { ok: await cancelPending(await getDb(), scopeOf(u), String(id)) };
  } catch {
    return { ok: false };
  }
}

export async function assistantHistoryAction() {
  try {
    const u = await requirePerm("assistant.use");
    return (await chatHistory(await getDb(), u.id)).map((m) => ({ id: m.id, role: m.role, content: m.content, cards: m.cards }));
  } catch {
    return [];
  }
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
