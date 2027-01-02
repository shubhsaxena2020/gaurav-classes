import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { after } from "next/server";
import type { DB } from "@/db";
import { bookProjects as jobs, branches, userBranches, users } from "@/db/schema";
import { viewerContext } from "@/server/access";
import { makeScope } from "@/server/scope";
import { Boundary, rosterNames } from "../../boundary";
import { directGo, goSession } from "../../provider";
import { assertAiSwitches, callModel } from "../call";
import { letterhead } from "../documents/letterhead";
import { agentConfigFromEnv, openAiChat, type ChatLlm } from "../llm";
import { currentTurn } from "../turn-state";
import "../web-research";
import { toolByName } from "../tools";
import { advance, plan, type Ask, type Source } from "./author";
import { allowed, limits, type Row } from "./store";

// Iceman is restricted to the single-process sample demo. Share its four slots
// across route bundles, users and even requests still finishing after Stop.
const active = globalThis as typeof globalThis & { __gcBookCalls?: number };
async function withSlot<T>(signal: AbortSignal, run: () => Promise<T>) {
  active.__gcBookCalls ??= 0;
  for (let i = 0; i < 160 && active.__gcBookCalls >= 4; i++) {
    signal.throwIfAborted();
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  signal.throwIfAborted();
  if (active.__gcBookCalls >= 4) throw Error("Project capacity reached");
  active.__gcBookCalls++;
  try {
    return await run();
  } finally {
    active.__gcBookCalls--;
  }
}

function projectModel(onCall: () => void): ChatLlm {
  const cfg = agentConfigFromEnv();
  if (!cfg || !directGo(cfg.baseUrl)) throw Error("Configure OpenCode Go");
  // Disable racing. One request per slot, then a bounded wait before switching to the spare.
  const model = openAiChat(cfg, fetch, true);
  return {
    ...model,
    async chat(messages, opts) {
      let limited = false;
      try {
        return await model.chat(messages, {
          ...opts,
          onAttempt: (event) => {
            if (event === "start") onCall();
            if (event === "throttled") limited = true;
          },
        });
      } catch (e) {
        if (!limited) throw e;
        await new Promise((resolve) => setTimeout(resolve, 5000));
        return openAiChat({ ...cfg, model: cfg.fallbackModel || cfg.model }, fetch, true).chat(messages, {
          ...opts,
          onAttempt: (event) => {
            if (event === "start") onCall();
          },
        });
      }
    },
  };
}

async function context(db: DB, row: Row) {
  const [user] = await db
    .select({ id: users.id, role: users.role, name: users.name })
    .from(users)
    .where(and(eq(users.id, row.userId), eq(users.active, true), isNull(users.deletedAt)));
  if (!user) throw Error("Account unavailable");
  const branchId = row.branchId;
  const [member] = await db
    .select()
    .from(userBranches)
    .where(and(eq(userBranches.userId, user.id), eq(userBranches.branchId, branchId)));
  const family = ["student", "parent"].includes(user.role);
  if (family ? (await viewerContext(db, user))?.branchId !== branchId : !member && user.role !== "super_admin")
    throw Error("Access changed");
  const scope = makeScope({ ...user, branchIds: [branchId] });
  await assertAiSwitches(db, scope, "assistant", { branchId });
  allowed(scope.role, row.data.spec, await limits(db, branchId));
  const [branch] = await db
    .select()
    .from(branches)
    .where(and(eq(branches.id, branchId), eq(branches.active, true)));
  if (!branch) throw Error("Centre unavailable");
  return {
    scope,
    branchId,
    branch,
    db,
    ip: "",
    boundary: new Boundary({ names: await rosterNames(db, scope), inbound: "neutral" }),
  };
}

export async function step(db: DB, id: string, token?: string, llm?: ChatLlm) {
  const lease = crypto.randomUUID(),
    started = Date.now();
  const [row] = await db
    .update(jobs)
    .set({ lease, expires: new Date(started + 210000) })
    .where(
      and(
        eq(jobs.id, id),
        eq(jobs.status, "running"),
        token ? and(eq(jobs.lease, token), isNull(jobs.expires)) : or(isNull(jobs.expires), lt(jobs.expires, new Date())),
      ),
    )
    .returning();
  if (!row) return;
  const { data } = row,
    guard = and(eq(jobs.id, id), eq(jobs.lease, lease), eq(jobs.status, "running"));
  let files: Row["files"] = null,
    status = "running";
  try {
    const ctx = await context(db, row);
    const signal = AbortSignal.timeout(160000);
    const ask: Ask = (prompt) =>
      withSlot(signal, async () => {
        if (llm) data.calls++;
        const reply = await goSession.run(id, () =>
          callModel(
            { ...ctx, signal, llm: llm ?? projectModel(() => data.calls++), message: { reserved: true } },
            "assistant",
            [{ role: "user", content: prompt }],
            { timeoutMs: 150000, maxTokens: 16000, temperature: 0.5 },
          ),
        );
        return reply.content ?? "";
      });
    if (!data.book) {
      data.book = await plan(data.spec, ask);
      // An order that cannot be met is refused now, before anything is made from it.
      const { CannotFit, fitted } = await import("./publish");
      try {
        data.book = await fitted(data.book, { centre: ctx.branch.name, edition: "" });
      } catch (e) {
        if (!(e instanceof CannotFit)) throw e;
        data.error = e.message;
        status = "failed";
      }
    } else if (data.spec.kind === "report" && !data.book.sources) {
      if (
        !llm &&
        [process.env.AI_AGENT_MODEL || process.env.AI_MODEL, process.env.AI_FALLBACK_MODEL].includes(
          "iceman-contributor-free",
        )
      ) {
        throw Error("Use a non-training model for research");
      }
      const lookup = toolByName("research")!;
      const args = lookup.schema.parse({ question: data.spec.brief.slice(0, 600), depth: "deep" });
      const result = await lookup.prepare({ ...ctx, signal, now: new Date() }, args);
      if (result.kind !== "answer") throw Error("Research unavailable");
      type Fact = { title: string; url: string; date?: string; checked?: string; passages: string[] };
      const facts = (result.model as { facts?: Fact[] }).facts ?? [];
      const sources: Source[] = facts
        .filter((f) => f.passages?.length && (f.date || f.checked))
        .slice(0, 12)
        .map((f) => ({
          title: f.title.slice(0, 100),
          url: f.url,
          date: f.date || f.checked!,
          passage: f.passages.join(" ").slice(0, 1800),
        }));
      if (!sources.length) throw Error("No dated sources");
      data.book.sources = sources;
    } else {
      const book = data.book,
        pending =
          data.retry === undefined ? book.parts.filter((p) => p.state !== "done").slice(0, 4) : [book.parts[data.retry]];
      if (!pending.length) {
        const { publish } = await import("./publish");
        const result = await publish(book, ctx.branch.name, (await letterhead(db, ctx.branchId)).logo);
        if (result.pages > (await limits(db, ctx.branchId)).pages) throw Error("Page limit");
        // The fitting may have changed how many questions the book has.
        data.book = result.book;
        files = Object.fromEntries(Object.entries(result.files).map(([name, bytes]) => [name, bytes.toString("base64")]));
        data.output = {
          pages: result.pages,
          checked: result.checked,
          arithmetic: result.arithmetic,
          names: Object.keys(files),
        };
        status = "done";
      } else {
        const results = await Promise.allSettled(
          pending.map(async (part) => {
            if (part.rounds >= 5 && part.state === "writing") throw Error("Retry required");
            const next = await advance(book, part, ask);
            // Reserve accepted questions before yielding to another completed solver.
            Object.assign(part, next);
            // Save just this part. A slower sibling or a stale invocation cannot replace it.
            const index = book.parts.indexOf(part);
            await db
              .update(jobs)
              .set({
                data: sql`jsonb_set(${jobs.data},array['book','parts',${String(index)}],${JSON.stringify(next)}::jsonb)`,
              })
              .where(guard);
            if (data.retry === index && next.state === "done") delete data.retry;
          }),
        );
        if (results.some((r) => r.status === "rejected")) throw Error("Part incomplete");
      }
    }
    data.failures = 0;
  } catch {
    if (++data.failures >= 3) {
      data.error = "This step could not finish. Completed work is saved. Resume or retry the unfinished part.";
      status = "failed";
    }
  }
  data.elapsed += Date.now() - started;
  const next = status === "running" ? crypto.randomUUID() : null;
  const [saved] = await db
    .update(jobs)
    .set({ status, data, files, lease: next, expires: null })
    .where(guard)
    .returning({ id: jobs.id });
  return saved && next;
}

// Only send a single-use continuation to our deployment. A missed handoff is recoverable on the next visit.
export function schedule(db: DB, id: string, token?: string) {
  after(() =>
    currentTurn.exit(async () => {
      const next = await step(db, id, token);
      if (!next) return;
      const origin = process.env.VERCEL_URL
        ? "https://" + process.env.VERCEL_URL
        : "http://127.0.0.1:" + (process.env.PORT || 3000);
      await fetch(origin + "/api/assistant/projects", {
        method: "POST",
        redirect: "error",
        headers: { "x-project-step": next },
        body: JSON.stringify({ id }),
        signal: AbortSignal.timeout(10000),
      }).catch(() => undefined);
    }),
  );
}
