import { and, count, desc, eq, gte, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { agentWork, bookProjects as jobs } from "@/db/schema";
import { AuthzError, UserError } from "@/lib/errors";
import { todayIST } from "@/lib/money";
import { assertBranch, type Scope } from "@/server/scope";
import { Boundary, rosterNames } from "../../boundary";
import { assertAiSwitches } from "../call";
import { chatThread } from "../chat-thread";
import type { ToolCtx } from "../tools";
import { specification, type Book, type Spec } from "./author";

export type Project = {
  spec: Spec;
  book?: Book;
  calls: number;
  failures: number;
  elapsed: number;
  error?: string;
  retry?: number;
  output?: { pages: number; checked: number; arithmetic: number; names: string[] };
};
export type Row = typeof jobs.$inferSelect;
export const defaults = { daily: 5, questions: 150, pages: 80 };
export async function limits(db: DB, branchId: string) {
  const [r] = await db
    .select()
    .from(agentWork)
    .where(and(eq(agentWork.branchId, branchId), eq(agentWork.kind, "project_limits"), eq(agentWork.ref, "settings")));
  return { ...defaults, ...(r?.data as Partial<typeof defaults>) };
}
export async function saveLimits(db: DB, scope: Scope, branchId: string, form: FormData) {
  if (scope.role !== "super_admin") throw new AuthzError();
  assertBranch(scope, branchId);
  const data = { ...defaults };
  for (const k of Object.keys(data) as (keyof typeof defaults)[]) {
    const n = Number(form.get(k));
    if (!Number.isInteger(n) || n < 1 || n > { daily: 50, questions: 200, pages: 120 }[k])
      throw new UserError("Invalid project limit.");
    data[k] = n;
  }
  await db
    .insert(agentWork)
    .values({ branchId, kind: "project_limits", ref: "settings", data })
    .onConflictDoUpdate({
      target: [agentWork.branchId, agentWork.kind, agentWork.ref],
      set: { data },
    });
}
export function allowed(role: Scope["role"], spec: Spec, max: typeof defaults) {
  if (
    role !== "super_admin" &&
    role !== "teacher" &&
    !(
      ["student", "parent"].includes(role) &&
      spec.kind === "notes" &&
      spec.chapters === 1 &&
      spec.questions <= 8 &&
      spec.pages <= 6
    )
  )
    throw new AuthzError("Only teachers and the owner can make full projects. Families can make short study notes.");
  if (spec.questions > max.questions || spec.pages > max.pages)
    throw new UserError("This project exceeds the centre’s size limit.");
}
export async function owned(db: DB, scope: Scope, id: string) {
  const [job] = await db
    .select()
    .from(jobs)
    .where(and(eq(jobs.id, id), eq(jobs.userId, scope.userId)));
  if (!job) throw new AuthzError();
  assertBranch(scope, job.branchId);
  await assertAiSwitches(db, scope, "assistant", { branchId: job.branchId });
  allowed(scope.role, job.data.spec, { ...defaults, questions: 200, pages: 120 });
  return job;
}
export type Edit = { chapter?: number; instruction?: string; add?: number; colour?: string };
export function revise(book: Book, edit: Edit) {
  const copy = structuredClone(book);
  const chapter = (edit.chapter ?? copy.plan.chapters.length) - 1;
  if (!copy.plan.chapters[chapter]) throw new UserError("Choose an existing chapter.");
  if (edit.colour) copy.spec.colour = edit.colour;
  if (edit.instruction)
    for (const part of copy.parts.filter((p) => p.chapter === chapter)) {
      Object.assign(part, {
        state: "writing",
        instruction: edit.instruction,
        draft: [],
        accepted: [],
        rounds: 0,
        rejected: 0,
        lesson: undefined,
      });
    }
  if (edit.add) {
    copy.spec.questions += edit.add;
    for (let i = 0; i < edit.add; i += 8)
      copy.parts.push({
        chapter,
        batch: copy.parts.filter((p) => p.chapter === chapter).length,
        count: Math.min(8, edit.add - i),
        draft: [],
        accepted: [],
        rounds: 0,
        rejected: 0,
        state: "writing",
      });
  }
  return copy;
}
export async function start(ctx: ToolCtx, input: Spec | { edit: Edit }) {
  const { db, scope } = ctx,
    userId = scope.userId,
    thread = chatThread.getStore() ?? "";
  const branchId = await assertAiSwitches(db, scope, "assistant");
  if (ctx.tainted || ctx.attachments?.length)
    throw new UserError("Start a project in a clean turn without private material.");
  const boundary = new Boundary({ names: await rosterNames(db, scope), inbound: "neutral" });
  const clean = (s: string) => boundary.in(boundary.out(s));
  const max = await limits(db, branchId);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"book:" + userId}))`);
    const mine = eq(jobs.userId, userId);
    const [running] = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(mine, eq(jobs.status, "running")));
    if (running) throw new UserError("Finish or stop your current project first.");
    const [day] = await tx
      .select({ n: count() })
      .from(jobs)
      .where(and(mine, gte(jobs.createdAt, new Date(todayIST(ctx.now) + "T00:00:00+05:30"))));
    if (day.n >= max.daily) throw new UserError("Daily project limit reached.");
    let spec: Spec,
      book: Book | undefined,
      version = 1;
    if ("edit" in input) {
      const [prior] = await tx
        .select()
        .from(jobs)
        .where(and(mine, eq(jobs.thread, thread), eq(jobs.branchId, branchId), eq(jobs.status, "done")))
        .orderBy(desc(jobs.createdAt))
        .limit(1);
      if (!prior?.data.book) throw new UserError("Finish a project in this chat first.");
      const e = input.edit;
      book = revise(prior.data.book, { ...e, instruction: e.instruction && clean(e.instruction) });
      spec = specification.parse(book.spec);
      version = prior.version + 1;
    } else spec = { ...input, brief: clean(input.brief) };
    allowed(scope.role, spec, max);
    if (spec.kind === "mock" && spec.questions < spec.chapters)
      throw new UserError("Include at least one question per test section.");
    if (
      spec.kind === "report" &&
      [process.env.AI_AGENT_MODEL || process.env.AI_MODEL, process.env.AI_FALLBACK_MODEL].includes("iceman-contributor-free")
    )
      throw new UserError("Research needs a non-training model for public sources.");
    const [row] = await tx
      .insert(jobs)
      .values({ userId, branchId, thread, version, data: { spec, book, calls: 0, elapsed: 0, failures: 0 } })
      .returning();
    return row;
  });
}

export async function control(db: DB, scope: Scope, id: string, action: "stop" | "resume" | "retry", part?: number) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"book:" + scope.userId}))`);
    const row = await owned(tx, scope, id);
    if (row.status === "done") throw new UserError("Use a new version for finished work.");
    const data = row.data;
    if (action === "retry") {
      const target = part === undefined ? undefined : data.book?.parts[part];
      if (!target || target.state === "done") throw new UserError("Select an unfinished part.");
      target.rounds = 0;
      data.retry = part;
    }
    if (action !== "stop") {
      if (row.status === "running") throw new UserError("Already running.");
      allowed(scope.role, data.spec, await limits(tx, row.branchId));
      data.failures = 0;
      delete data.error;
      const [other] = await tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(eq(jobs.userId, scope.userId), eq(jobs.status, "running")));
      if (other) throw new UserError("Stop your other project before resuming this one.");
    }
    const [updated] = await tx
      .update(jobs)
      .set({
        status: action === "stop" ? "stopped" : "running",
        lease: null,
        expires: null,
        ...(action === "stop" ? {} : { data }),
      })
      .where(and(eq(jobs.id, id), eq(jobs.status, row.status)))
      .returning();
    if (!updated) throw new UserError("Refresh the project.");
    return updated;
  });
}
