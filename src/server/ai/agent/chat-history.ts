import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { aiChatMessages as chat, aiPendingActions as pending, aiCalls, agentWork } from "@/db/schema";
import type { TurnCard } from "./loop";
import type { MemoryCard } from "./memory";
import { aiScope } from "./call";
import { ensureAssistantRev } from "./lifecycle";
import { viewerContext } from "../../access";
import { AuthzError } from "@/lib/errors";
import { discardUnfinished } from "./turn-state";
import { deleteJobs, jobsInThread, view } from "./job";
import type { JobView } from "./events";
import { inThread, threadKey } from "./chat-thread";
import type { Scope } from "../../scope";

type Meta = MemoryCard & { heartbeat?: number; done?: boolean; stopped?: boolean; calls?: string[]; attachments?: string[] };
export type ChatSummary = { id: string; title: string };
export type ChatAccess = { db: DB; scope: Scope; child?: string };
export async function chatAccess({ db, scope, child }: ChatAccess): Promise<ChatAccess> {
  await ensureAssistantRev(db, scope.userId);
  const current = await aiScope(db, scope, "assistant");
  const family = scope.role === "student" || scope.role === "parent";
  const student = family && await viewerContext(db, { id: scope.userId, role: scope.role }, child);
  if (family && (!student || !current.branchIds.includes(student.branchId))) throw new AuthzError();
  return { db, scope: current, child: student ? student.studentId : undefined };
}

export async function threadFiles(ctx: ChatAccess, id = "") {
  const access = await chatAccess(ctx);
  const rows = await ctx.db.select({ cards: chat.cards }).from(chat).where(and(owned(access), inThread(id),
    eq(chat.role, "assistant"), sql`${chat.cards} @> '[{"type":"file"}]'::jsonb`)).orderBy(desc(chat.createdAt)).limit(40);
  return rows.flatMap(row => (row.cards as TurnCard[]).flatMap(c => c.type === "file" ? [c.href.split("/").at(-1)!] : []));
}

function owned({ scope, child }: ChatAccess) {
  return and(eq(chat.userId, scope.userId), sql`coalesce(${chat.cards}->-1->>'child','') = ${child ?? ""}
    and coalesce(${chat.cards}->-1->'branches','[]'::jsonb) <@ ${JSON.stringify(scope.branchIds)}::jsonb
    and ${chat.createdAt} >= now() - interval '30 days'`);
}

export async function conversations(ctx: ChatAccess): Promise<ChatSummary[]> {
  return ctx.db.select({ id: threadKey, title: sql<string>`coalesce(max(${chat.cards}->-1->>'title'),
    (array_agg(left(${chat.content}, 72) order by ${chat.createdAt}))[1])` })
    .from(chat).where(and(owned(ctx), eq(chat.role, "user"))).groupBy(threadKey).orderBy(desc(sql`max(${chat.createdAt})`));
}

export async function readConversation(ctx: ChatAccess, id: string) {
  const rows = await ctx.db.select().from(chat).where(and(owned(ctx), inThread(id))).orderBy(asc(chat.createdAt));
  const previewIds = rows.flatMap(row => (row.cards as TurnCard[]).flatMap(c => c.type === "preview" ? [c.actionId] : []));
  const states = previewIds.length ? await ctx.db.select({ id: pending.id, status: pending.status, expires: pending.expiresAt })
    .from(pending).where(and(eq(pending.userId, ctx.scope.userId), inArray(pending.id, previewIds))) : [];
  const jobs = await jobsInThread(ctx.db, ctx.scope.userId, id);
  const messages = rows.map(row => {
    const meta = (row.cards as Meta[]).at(-1);
    const cards = (row.cards as (TurnCard | Meta)[]).flatMap((c): TurnCard[] => {
      if (c.type === "assistant_results") return [];
      if (c.type !== "preview") return [c];
      const state = states.find(s => s.id === c.actionId);
      if (state?.status === "pending" && +state.expires > Date.now()) return [c];
      return [{ type: "result", title: c.preview.title, text: state?.status === "confirmed" ? "Confirmed" :
        state?.status === "cancelled" ? "Cancelled" : "This preview is no longer available." }];
    });
    return { id: row.id, role: row.role as "user" | "assistant", content: row.content, cards,
      steps: [], suggestions: meta?.steps?.map(step => step.label) ?? [], stopped: meta?.stopped,
      working: row.role === "user" && !meta?.stopped && !meta?.done && (meta?.heartbeat ?? 0) > Date.now() - 35_000,
      job: undefined as JobView | undefined };
  });
  // Where each long order stands now, on its reply. One that never answered gets a reply made from what was saved.
  for (const { id: jobId, state } of jobs) {
    const asked = messages.findIndex(m => m.id === jobId);
    if (asked < 0) continue;
    const job = view(jobId, state);
    let reply = messages.find(m => m.id === state.replyId);
    if (!reply) {
      reply = { id: state.replyId, role: "assistant", content: "", cards: state.cards, steps: [], suggestions: [], stopped: undefined, working: false, job: undefined };
      messages.splice(asked + 1, 0, reply);
      messages[asked].working = false;
    }
    reply.job = job;
    reply.working = job.status === "running";
  }
  return messages;
}

export async function changeConversation(ctx: ChatAccess, id: string, title: string | null) {
  const where = and(owned(ctx), inThread(id));
  const user = ctx.scope.userId;
  if (title !== null) {
    const legacy = [{ type: "assistant_results", results: [], branches: ctx.scope.branchIds, title }];
    await ctx.db.update(chat).set({ cards: sql`case when ${chat.cards} = '[]'::jsonb then ${JSON.stringify(legacy)}::jsonb
      else jsonb_set(${chat.cards}, '{-1,title}', to_jsonb(${title}::text)) end` })
      .where(and(where, eq(chat.role, "user")));
    return;
  }
  await ctx.db.transaction(async tx => {
    const rows = await tx.select({ role: chat.role, cards: chat.cards }).from(chat).where(where).for("update");
    for (const row of rows) {
      if (row.role === "user") await discardUnfinished(tx as unknown as DB, user, row.cards);
    }
    const jobs = await jobsInThread(tx as unknown as DB, user, id);
    await deleteJobs(tx as unknown as DB, user, jobs.map(j => j.id));
    const cards = rows.flatMap(r => r.cards as (TurnCard | Meta)[]);
    const tokens = cards.flatMap(c => c.type === "preview" ? [c.actionId] : []);
    const calls = cards.flatMap(c => c.type === "assistant_results" ? c.calls ?? [] : []);
    const files = cards.flatMap(c => {
      if (c.type === "assistant_results") return c.attachments ?? [];
      if (c.type !== "file") return [];
      return [c.href, (c as { answerKey?: { href: string } }).answerKey?.href].flatMap(href => {
        const key = href?.split("/").at(-1);
        return key ? ["export:" + key, "remake:" + key] : [];
      });
    });
    if (tokens.length) await tx.update(pending).set({ status: "cancelled", payload: {}, preview: {}, result: {} })
      .where(and(eq(pending.userId, user), inArray(pending.id, tokens), eq(pending.status, "pending")));
    if (calls.length) await tx.update(aiCalls).set({ prompt: "" }).where(and(eq(aiCalls.userId, user), inArray(aiCalls.id, calls)));
    if (files.length) await tx.delete(agentWork).where(and(eq(agentWork.userId, user), eq(agentWork.kind, "assistant_file"), inArray(agentWork.ref, files)));
    await tx.delete(chat).where(where);
  });
}
