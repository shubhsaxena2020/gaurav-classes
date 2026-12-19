/**
 * DEMO-ONLY scripted step executor for the workspace (WP-09). Real executors do not exist yet; this one lets the UI be exercised
 * end to end: realistic progress and message events, one `needs_confirm`, and a result. It reads and writes NOTHING in the centre's
 * data; every figure is a fixed, fictional number.
 *
 * It is registered only when `demoExecutorEnabled` says so (two explicit flags, no Vercel metadata, local database). Every result it
 * writes is labelled as a simulation; nothing it does is a durable domain outcome.
 */
import { createHash } from "node:crypto";
import { authorizeEffect, CLEAN } from "../core/contract";
import { sql } from "drizzle-orm";
import type { DB } from "@/db";
import { rows } from "../runtime/db";
import { emit } from "../runtime/events";
import type { StepCtx, StepExecutor, StepOutcome } from "../runtime/engine";
import { skillById } from "@/components/harness/workspace/skills";

/**
 * Fails closed: needs BOTH explicit flags, no Vercel metadata at all (Vercel sets VERCEL on production AND preview), and a loopback database whose name starts with gc_demo (an isolated demo database, never the app's own).
 * An inherited flag on a preview, or a deployment whose metadata is missing but whose database is remote, never enables it (H9-05).
 */
export const demoExecutorEnabled = (env: Record<string, string | undefined> = process.env): boolean => {
  if (env.HARNESS_DEMO_EXECUTOR !== "1" || env.HARNESS_DEMO_LOCAL !== "1") return false;
  if (env.VERCEL || env.VERCEL_ENV || env.VERCEL_URL) return false;
  const url = env.DATABASE_URL || env.POSTGRES_URL;
  if (!url) return false;
  try {
    const u = new URL(url);
    // Loopback alone is not isolation (it can be the everyday app database): the demo only runs on a database created for it, named gc_demo*.
    return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(u.hostname) && /^gc_demo[a-z0-9_]*$/.test(decodeURIComponent(u.pathname.replace(/^\//, "")));
  } catch {
    return false;
  }
};

/** The demo database is designated by a comment set on it when the fixture is provisioned: `comment on database <name> is '${DEMO_FIXTURE_MARKER}'`. A name prefix alone proves nothing. */
export const DEMO_FIXTURE_MARKER = "gc-harness-demo-fixture";
let fixtureOk = false;
export async function demoFixtureVerified(db: DB): Promise<boolean> {
  if (fixtureOk) return true;
  try {
    const r = await rows<{ c: string | null }>(db, sql`select shobj_description(oid, 'pg_database') as c from pg_database where datname = current_database()`);
    fixtureOk = r[0]?.c === DEMO_FIXTURE_MARKER;
  } catch {
    fixtureOk = false;
  }
  return fixtureOk;
}

const delayMs = (): number => {
  const n = Number(process.env.HARNESS_DEMO_DELAY_MS);
  return Number.isFinite(n) && n >= 0 && n <= 5000 ? n : 450;
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const ok = (output: unknown): StepOutcome => ({ status: "ok", output, lineage: CLEAN });

/** One durable, idempotent event write inside the fenced transaction. `perm` is re-checked on fresh authority at the write (H9-07). */
const say = (ctx: StepCtx, perm: string, key: string, type: "step.progress" | "message", data: unknown, approved = false) =>
  ctx.effect({ kind: "db", key: `${approved ? "approved" : "say"}:${ctx.stepIdx}:${key}`.slice(0, 120), perm, apply: async (tx) => ((await emit(tx, ctx.runId, type, data)), true) });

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

/** The typed preview of the one write this demo can ask about. Built from the step's own args, so the approval and the commit see the same bytes. */
export const savePreview = (args: unknown): { label: string; value: string }[] => [
  { label: "Simulation", value: "Demo only. Nothing is written to the centre's data" },
  { label: "Would create draft test", value: `Weekly ${SUBJECT[str(args, "subject", "maths")] ?? "Maths"} test` },
  { label: "Questions", value: `${num(args, "questions", 20)} (${str(args, "level", "mixed")} difficulty)` },
  { label: "Visible to students", value: "No, it would be a draft" },
  { label: "Existing tests", value: "Not changed" },
];
/** Approval id bound to this run, this step and this exact change set (H9-02): a different run, step or preview gives a different id. */
export const approvalId = (runId: string, stepIdx: number, changes: { label: string; value: string }[]): string => `ap_${createHash("sha256").update(JSON.stringify([runId, stepIdx, changes])).digest("hex").slice(0, 40)}`;

async function run(ctx: StepCtx, perm: string, steps: [string, number][]): Promise<void> {
  for (let i = 0; i < steps.length; i++) {
    await ctx.checkpoint(perm);
    await sleep(delayMs());
    await say(ctx, perm, `p${i}`, "step.progress", { stepId: ctx.step.id, message: steps[i][0], pct: steps[i][1] });
  }
}

export const demoExecutor: StepExecutor = async (ctx) => {
  const m = /^demo\.([a-z_]+)\.([a-z_]+)$/.exec(ctx.step.name);
  const skill = m ? skillById(m[1]) : undefined;
  if (!m || !skill) return { status: "error", code: "invalid_input", message: "This step is not part of the demo.", retryable: false };
  // Authority is loaded fresh for every step, and again at every effect with the skill's own permission.
  if (!authorizeEffect(ctx.authority, skill.perm)) return { status: "denied", reason: "permission" };
  const perm = skill.perm;
  const step = m[2];
  const a = ctx.step.args;

  switch (`${skill.id}.${step}`) {
    case "weekly_test.gather":
      await run(ctx, perm, [["Reading the syllabus topics", 40], ["Looking at the last four tests", 100]]);
      return ok({ topics: 6 });
    case "weekly_test.draft": {
      const n = num(a, "questions", 20);
      await run(ctx, perm, [[`Drafting ${Math.ceil(n / 2)} of ${n} questions`, 50], [`Drafting ${n} of ${n} questions`, 100]]);
      return ok({ questions: n });
    }
    case "weekly_test.check": {
      await run(ctx, perm, [["Solving each question again", 60], ["Comparing with the answer key", 100]]);
      await say(ctx, perm, "chk", "message", { text: `Answer keys checked for all ${num(a, "questions", 20)} questions. 0 flagged. (Demo data.)` });
      return ok({ flagged: 0 });
    }
    case "weekly_test.save": {
      const changes = savePreview(a);
      const pendingId = approvalId(ctx.runId, ctx.stepIdx, changes);
      const answer = ctx.answer as { confirm?: unknown; pendingId?: unknown } | undefined;
      // The preview travels WITH the approval request (typed, stored with the wait), so there is no separate narrative to drift from it.
      if (answer === undefined) return { status: "needs_confirm", pendingId, changes };
      if (answer.confirm !== true || answer.pendingId !== pendingId) return { status: "error", code: "conflict", message: "That approval does not match this change. Start the skill again.", retryable: false };
      // The write is authorised again on freshly loaded authority, with the skill's permission, inside the effect.
      await ctx.checkpoint(perm);
      await sleep(delayMs());
      await say(ctx, perm, "done", "message", { text: `Simulated: a draft test with ${num(a, "questions", 20)} questions would have been saved. Nothing was written to the centre's data.` }, true);
      return ok({ simulated: true });
    }
    case "fee_attendance_report.fees": {
      await run(ctx, perm, [["Adding up receipts", 50], ["Finding pending dues", 100]]);
      await say(ctx, perm, "fees", "message", { text: `Fees ${PERIOD[str(a, "period", "this_month")] ?? "this month"}: collected Rs 4,82,500 from 118 payments; pending Rs 1,36,000 across 31 students. (Demo data.)` });
      return ok({ collected: 482500 });
    }
    case "fee_attendance_report.attend": {
      await run(ctx, perm, [["Reading attendance sheets", 60], ["Counting absences", 100]]);
      await say(ctx, perm, "att", "message", { text: "Attendance: 91 percent present. 4 students absent three days running. (Demo data.)" });
      return ok({ present: 91 });
    }
    case "fee_attendance_report.report": {
      await run(ctx, perm, [["Writing the summary", 100]]);
      const scope = str(a, "scope", "both");
      const parts = [scope !== "attendance" ? "collections are on track; follow up the 31 pending dues" : "", scope !== "fees" ? "follow up the 4 repeated absences" : ""].filter(Boolean);
      await say(ctx, perm, "sum", "message", { text: `Summary: ${parts.join(" and ")}. (Demo data.)` });
      return ok({ done: true });
    }
    case "needs_attention.scan":
      await run(ctx, perm, [["Reading admissions", 40], ["Reading fees and attendance", 100]]);
      return ok({ scanned: 3 });
    case "needs_attention.rank":
      await run(ctx, perm, [["Ranking by urgency", 100]]);
      await say(ctx, perm, "rank", "message", { text: ["1. 6 admission requests are waiting", "2. 31 students have overdue fees", "3. Attendance is not marked for 2 batches today", "(Demo data.)"].join("\n") });
      return ok({ items: 3 });
    default:
      return { status: "error", code: "invalid_input", message: "This step is not part of the demo.", retryable: false };
  }
};
