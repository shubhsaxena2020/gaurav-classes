import { randomUUID } from "node:crypto";
import { UserError } from "@/lib/errors";
import { assertAiAllowed, assertModelConfigured, callModel } from "../call";
import { Boundary, rosterNames } from "../../boundary";
import { allocate, buildGeneratePrompt, buildSolvePrompt, DIFFICULTY_MIX } from "../../testgen/generate";
import { parseJsonArray, parseSolver, reviewFlags, similarity, validateGenerated, type GeneratedQuestion } from "../../testgen/checks";
import { finishGenerationJob, orderWorkId, reserveGenerationJob } from "../../testgen/jobs";
import type { ToolCtx } from "../tools";

export type Shortage = { subject: string; chapter?: string; difficulty?: GeneratedQuestion["difficulty"]; count: number; avoid: string[] };

// Reuse create_paper's setter, blind solver and arithmetic checks without creating a dashboard draft on a read.
export async function writeShortages(ctx: ToolCtx, branchId: string, exam: string, requests: Shortage[]) {
  if (requests.reduce((sum, r) => sum + Math.ceil(r.count / 5), 0) > 2)
    throw new UserError("Writing and checking that many new questions would take too long. Use more bank questions or request five new questions at a time.");
  await assertAiAllowed(ctx.db, ctx.scope, "test_generator", { branchId, now: ctx.now });
  await assertModelConfigured(ctx);
  const boundary = new Boundary({ names: await rosterNames(ctx.db, ctx.scope), inbound: "neutral" });
  const job = await reserveGenerationJob(ctx.db, { branchId, userId: ctx.scope.userId, useWeb: false, now: ctx.now,
    workId: ctx.jobId ? orderWorkId(ctx.jobId, requests, randomUUID()) : undefined });
  const ask = async (label: string, { system, prompt }: { system: string; prompt: string }) => {
    ctx.signal?.throwIfAborted();
    const step = { id: randomUUID(), label };
    ctx.emit?.({ type: "step", step: { ...step, status: "running" } });
    try {
      const reply = await callModel({ ...ctx, branchId, boundary }, "test_generator",
        [{ role: "system", content: system }, { role: "user", content: prompt }], { maxTokens: 6000, timeoutMs: 60000 });
      ctx.emit?.({ type: "step", step: { ...step, status: "done" } });
      return reply.content ?? "";
    } catch (e) {
      ctx.emit?.({ type: "step", step: { ...step, status: "failed" } });
      throw e;
    }
  };
  const sections: GeneratedQuestion[][] = [];
  try {
    for (const { subject, chapter, difficulty, count, avoid } of requests) {
      const accepted: GeneratedQuestion[] = [];
      for (let round = 0; accepted.length < count && round < Math.ceil(count / 5) + 2; round++) {
        const n = Math.min(5, count - accepted.length);
        const mix = DIFFICULTY_MIX.mixed;
        const alloc = difficulty ? { easy: 0, medium: 0, hard: 0, [difficulty]: n }
          : allocate(n, { easy: mix.easy / 100, medium: mix.medium / 100, hard: mix.hard / 100 });
        const prompt = buildGeneratePrompt({ exam, subject, section: chapter || subject, count: n,
          alloc, instructions: "Four-option single-answer questions. Include calc for arithmetic. " + (chapter ?? ""),
          sources: [], avoid: [...avoid, ...accepted.map(q => q.body)].slice(-50) });
        const items = parseJsonArray(await ask("Writing " + n + " " + subject + " questions", prompt))
          .map(validateGenerated).flatMap(v => v.ok && (!difficulty || v.q.difficulty === difficulty) ? [v.q] : []).slice(0, n).map((q, i) => ({ id: String(i + 1), q }));
        if (!items.length) continue;
        const solved = parseSolver(await ask("Checking " + items.length + " answers independently", buildSolvePrompt(items)));
        for (const { id, q } of items) {
          if (reviewFlags(q, solved.find(s => s.id === id)).length) continue;
          if ([...avoid, ...sections.flat().map(a => a.body), ...accepted.map(a => a.body)].some(b => similarity(b, q.body) >= .85)) continue;
          accepted.push(q);
        }
      }
      if (accepted.length < count) throw new UserError("Only " + accepted.length + " of " + count + " new " + subject + " questions passed independent checks. Request fewer questions.");
      sections.push(accepted);
    }
    await finishGenerationJob(ctx.db, job.jobId, { status: "done" });
    return sections;
  } catch (e) {
    await finishGenerationJob(ctx.db, job.jobId, { status: "failed" });
    throw e;
  }
}
