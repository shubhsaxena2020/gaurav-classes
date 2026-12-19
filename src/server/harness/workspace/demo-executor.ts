/**
 * DEMO-ONLY scripted step executor for the workspace (WP-09). Real executors do not exist yet; this one lets the UI be exercised
 * end to end: realistic progress and message events, one `needs_confirm`, and a result. It reads and writes NOTHING in the centre's
 * data; every figure is a fixed, fictional number.
 *
 * It is registered only when HARNESS_DEMO_EXECUTOR=1 and the deployment is not Vercel production (`demoExecutorEnabled`). The flag is
 * not set in any deployed environment; setting it by mistake on production is still refused here.
 */
import { authorizeEffect, CLEAN } from "../core/contract";
import { emit } from "../runtime/events";
import type { StepCtx, StepExecutor, StepOutcome } from "../runtime/engine";
import { skillById } from "@/components/harness/workspace/skills";

export const demoExecutorEnabled = (env: Record<string, string | undefined> = process.env): boolean => env.HARNESS_DEMO_EXECUTOR === "1" && env.VERCEL_ENV !== "production";

const delayMs = (): number => {
  const n = Number(process.env.HARNESS_DEMO_DELAY_MS);
  return Number.isFinite(n) && n >= 0 && n <= 5000 ? n : 450;
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const ok = (output: unknown): StepOutcome => ({ status: "ok", output, lineage: CLEAN });

/** One durable, idempotent event write inside the fenced transaction (a retried step does not repeat it). */
const say = (ctx: StepCtx, key: string, type: "step.progress" | "message", data: unknown) =>
  ctx.effect({ kind: "db", key: `say:${ctx.step.id}:${key}`.slice(0, 120), apply: async (tx) => ((await emit(tx, ctx.runId, type, data)), true) });
const progress = (ctx: StepCtx, key: string, message: string, pct: number) => say(ctx, key, "step.progress", { stepId: ctx.step.id, message, pct });

const num = (args: unknown, k: string, d: number): number => {
  const v = (args as Record<string, unknown> | undefined)?.[k];
  return typeof v === "number" && Number.isFinite(v) ? v : d;
};
const str = (args: unknown, k: string, d: string): string => {
  const v = (args as Record<string, unknown> | undefined)?.[k];
  return typeof v === "string" ? v.slice(0, 40) : d;
};
const SUBJECT: Record<string, string> = { maths: "Maths", reasoning: "Reasoning", english: "English", gk: "General knowledge" };
const PERIOD: Record<string, string> = { this_month: "this month", last_month: "last month", last_7_days: "the last 7 days" };

export const CONFIRM_ID = (stepId: string) => `demo-confirm-${stepId}`.slice(0, 64);

async function run(ctx: StepCtx, steps: [string, number][]): Promise<void> {
  for (let i = 0; i < steps.length; i++) {
    await ctx.checkpoint();
    await sleep(delayMs());
    await progress(ctx, `p${i}`, steps[i][0], steps[i][1]);
  }
}

export const demoExecutor: StepExecutor = async (ctx) => {
  const m = /^demo\.([a-z_]+)\.([a-z_]+)$/.exec(ctx.step.name);
  const skill = m ? skillById(m[1]) : undefined;
  if (!m || !skill) return { status: "error", code: "invalid_input", message: "This step is not part of the demo.", retryable: false };
  // Authority is loaded fresh for every step (and again below for the write): a teacher cannot run a fee step even by sending the plan by hand.
  if (!authorizeEffect(ctx.authority, skill.perm)) return { status: "denied", reason: "permission" };
  const step = m[2];
  const a = ctx.step.args;

  switch (`${skill.id}.${step}`) {
    case "weekly_test.gather":
      await run(ctx, [["Reading the syllabus topics", 40], ["Looking at the last four tests", 100]]);
      return ok({ topics: 6 });
    case "weekly_test.draft": {
      const n = num(a, "questions", 20);
      await run(ctx, [[`Drafting ${Math.ceil(n / 2)} of ${n} questions`, 50], [`Drafting ${n} of ${n} questions`, 100]]);
      return ok({ questions: n });
    }
    case "weekly_test.check": {
      await run(ctx, [["Solving each question again", 60], ["Comparing with the answer key", 100]]);
      await say(ctx, "chk", "message", { text: `Answer keys checked for all ${num(a, "questions", 20)} questions. 0 flagged. (Demo data.)` });
      return ok({ flagged: 0 });
    }
    case "weekly_test.save": {
      const pendingId = CONFIRM_ID(ctx.step.id);
      const answer = ctx.answer as { confirm?: unknown; pendingId?: unknown } | undefined;
      if (answer === undefined) {
        // Say exactly what will change BEFORE asking. The workspace shows these lines on the Confirm card.
        const n = num(a, "questions", 20);
        await say(ctx, "preview", "message", { text: [`Create draft test: Weekly ${SUBJECT[str(a, "subject", "maths")] ?? "Maths"} test`, `Questions: ${n} (${str(a, "level", "mixed")} difficulty)`, "Visible to students: No, it is saved as a draft", "Existing tests: not changed"].join("\n") });
        return { status: "needs_confirm", pendingId };
      }
      if (answer.confirm !== true || answer.pendingId !== pendingId) return { status: "error", code: "conflict", message: "That confirmation does not match this step. Start the skill again.", retryable: false };
      // The write is authorised again right here, on authority loaded for THIS step, not on what was true when the card was shown.
      await ctx.checkpoint();
      if (!authorizeEffect(ctx.authority, skill.perm)) return { status: "denied", reason: "authority" };
      await sleep(delayMs());
      await say(ctx, "done", "message", { text: `Saved the draft test with ${num(a, "questions", 20)} questions. It is not visible to students until you publish it. (Demo only: nothing was written to the centre's data.)` });
      return ok({ saved: true });
    }
    case "fee_attendance_report.fees": {
      await run(ctx, [["Adding up receipts", 50], ["Finding pending dues", 100]]);
      await say(ctx, "fees", "message", { text: `Fees ${PERIOD[str(a, "period", "this_month")] ?? "this month"}: collected Rs 4,82,500 from 118 payments; pending Rs 1,36,000 across 31 students. (Demo data.)` });
      return ok({ collected: 482500 });
    }
    case "fee_attendance_report.attend": {
      await run(ctx, [["Reading attendance sheets", 60], ["Counting absences", 100]]);
      await say(ctx, "att", "message", { text: "Attendance: 91 percent present. 4 students absent three days running. (Demo data.)" });
      return ok({ present: 91 });
    }
    case "fee_attendance_report.report":
      await run(ctx, [["Writing the summary", 100]]);
      await say(ctx, "sum", "message", { text: "Summary: collections are on track; follow up the 31 pending dues and the 4 repeated absences. (Demo data.)" });
      return ok({ done: true });
    case "needs_attention.scan":
      await run(ctx, [["Reading admissions", 40], ["Reading fees and attendance", 100]]);
      return ok({ scanned: 3 });
    case "needs_attention.rank":
      await run(ctx, [["Ranking by urgency", 100]]);
      await say(ctx, "rank", "message", { text: ["1. 6 admission requests are waiting", "2. 31 students have overdue fees", "3. Attendance is not marked for 2 batches today", "(Demo data.)"].join("\n") });
      return ok({ items: 3 });
    default:
      return { status: "error", code: "invalid_input", message: "This step is not part of the demo.", retryable: false };
  }
};
