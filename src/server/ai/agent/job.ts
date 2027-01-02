// A long order that does not fit in one request. Its state lives in one agent_work row, owned by one worker at a time.
import { createHash } from "node:crypto";
import { and, eq, like, lt, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { agentWork } from "@/db/schema";
import { AuthzError, UserError } from "@/lib/errors";
import type { TurnCard } from "./loop";
import type { OrderPart } from "./parts";
import type { JobView } from "./events";
import type { WorkResult } from "./work";
import type { PaperWork } from "./paper-work";

export const JOB_KIND = "assistant_job";
export const MAX_CONTINUATIONS = 10;
export const MAX_ACTIVE_MS = 25 * 60_000;
/** A worker that has not been heard from for this long is gone. */
const STALE_MS = 35_000;

export type JobState = {
  thread: string; child?: string; text: string; attachments: string[]; branches: string[]; revision: string;
  replyId: string;
  status: JobView["status"];
  /** The one worker allowed to write, and when it was last heard from. */
  lease: string; beat: number;
  runs: number; activeMs: number; failures: number; auto: boolean;
  parts: OrderPart[]; papers: PaperWork[]; cards: TurnCard[];
  /** Calls that made something, so the same call is never carried out twice. */
  ledger: Record<string, { result: string; cards: TurnCard[] }>;
  previews: string[]; saved: Pick<WorkResult, "ref" | "title" | "basis" | "source">[];
  tainted: boolean; sources: string[]; note: string;
};

const ref = (userId: string, id: string) => userId + ":" + id;
const row = (userId: string, id: string) => and(eq(agentWork.kind, JOB_KIND), eq(agentWork.userId, userId), eq(agentWork.ref, ref(userId, id)));
export const callKey = (name: string, args: string) => createHash("sha256").update(name + "\n" + args).digest("hex").slice(0, 24);
export const stoppedError = () => new UserError("This message was stopped.");

const alive = (s: JobState, now = Date.now()) => s.status === "running" && now - s.beat < STALE_MS;

export function view(id: string, s: JobState): JobView {
  const status = s.status === "running" && !alive(s) ? "waiting" : s.status;
  const parts = s.parts.length ? s.parts.map(p => {
    const paper = p.questions ? s.papers.find(x => x.asked === p.questions) : undefined;
    return { part: p.part, done: p.done, detail: paper ? paper.have + " of " + paper.asked + " questions" : !p.done ? p.reason : undefined };
  }) : s.papers.map(p => ({ part: p.title, done: p.have >= p.asked, detail: p.have + " of " + p.asked + " questions" }));
  return { id, status, auto: status === "waiting" && s.auto, runs: s.runs, parts, note: s.note || undefined };
}

export async function readJob(db: DB, userId: string, id: string) {
  const [found] = await db.select({ data: agentWork.data }).from(agentWork).where(row(userId, id));
  return found?.data as JobState | undefined;
}

async function locked<T>(db: DB, userId: string, id: string, change: (state: JobState | undefined, save: (next: JobState) => Promise<void>) => Promise<T>) {
  return db.transaction(async raw => {
    const tx = raw as unknown as DB;
    const [found] = await tx.select({ data: agentWork.data }).from(agentWork).where(row(userId, id)).for("update");
    return change(found?.data as JobState | undefined, async next => {
      await tx.update(agentWork).set({ data: next }).where(row(userId, id));
    });
  });
}

/** The first checkpoint of a turn creates the job. Later ones only write while this worker still owns it. */
export async function saveJob(db: DB, userId: string, branchId: string, id: string, state: JobState) {
  state.beat = Date.now();
  const inserted = await db.insert(agentWork).values({ branchId, userId, kind: JOB_KIND, ref: ref(userId, id), data: state })
    .onConflictDoNothing().returning({ id: agentWork.id });
  if (inserted.length) return;
  await locked(db, userId, id, async (old, save) => {
    if (!old || old.lease !== state.lease || old.status === "stopped") throw stoppedError();
    await save(state);
  });
}

/** Renews the lease, and refuses when the person pressed Stop or another worker took over. */
export async function beatJob(db: DB, userId: string, id: string, lease: string, renew: boolean) {
  await locked(db, userId, id, async (state, save) => {
    if (!state) return;
    if (state.lease !== lease || state.status === "stopped") throw stoppedError();
    if (renew) await save({ ...state, beat: Date.now() });
  });
}

/** One winner: a double click or a second tab finds the job already taken. */
export async function claimJob(db: DB, userId: string, id: string, access: { thread: string; child?: string; branches: string[]; revision: string }) {
  return locked(db, userId, id, async (state, save) => {
    if (!state || state.thread !== access.thread || state.child !== access.child || state.revision !== access.revision ||
        state.branches.some(b => !access.branches.includes(b))) throw new AuthzError();
    if (alive(state)) throw new UserError("This order is already being worked on.");
    if (state.status === "done" || state.status === "limit") throw new UserError("This order is already finished.");
    const next: JobState = { ...state, status: "running", lease: crypto.randomUUID(), beat: Date.now(), runs: state.runs + 1, note: "" };
    await save(next);
    return next;
  });
}

export async function releaseJob(db: DB, userId: string, id: string, lease: string) {
  await locked(db, userId, id, async (state, save) => {
    if (state?.lease === lease && state.status === "running") await save({ ...state, status: "waiting", auto: false, beat: 0, note: "The work stopped before it finished." });
  });
}

export async function stopJob(db: DB, userId: string, id: string) {
  return locked(db, userId, id, async (state, save) => {
    if (!state || state.status === "done" || state.status === "limit") return false;
    await save({ ...state, status: "stopped", auto: false, note: "Stopped. What was finished is kept." });
    return true;
  });
}

export async function jobsInThread(db: DB, userId: string, thread: string) {
  const rows = await db.select({ ref: agentWork.ref, data: agentWork.data }).from(agentWork)
    .where(and(eq(agentWork.kind, JOB_KIND), eq(agentWork.userId, userId), sql`data->>'thread' = ${thread}`));
  return rows.map(r => ({ id: r.ref.slice(userId.length + 1), state: r.data as JobState }));
}

export async function deleteJobs(db: DB, userId: string, ids?: string[], before?: Date) {
  if (ids) {
    for (const id of ids) await db.delete(agentWork).where(row(userId, id));
    return;
  }
  await db.delete(agentWork).where(and(eq(agentWork.kind, JOB_KIND), eq(agentWork.userId, userId), like(agentWork.ref, userId + ":%"),
    before ? lt(agentWork.createdAt, before) : undefined));
}
