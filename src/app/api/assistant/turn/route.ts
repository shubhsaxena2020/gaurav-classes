import { chatThread } from "@/server/ai/agent/chat-thread";
import { threadFiles } from "@/server/ai/agent/chat-history";
import { cancelTurn } from "@/server/ai/agent/turn-state";
import { after, type NextRequest } from "next/server";
import { z } from "zod";
import { AuthzError, toActionError } from "@/lib/action";
import { RateLimitError } from "@/lib/rate-limit";
import { sameOrigin } from "@/lib/same-origin";
import { continueTurn, runTurn } from "@/server/ai/agent/loop";
import { readJob, stopJob } from "@/server/ai/agent/job";
import { assistantContext } from "@/server/ai/agent/request";

export const maxDuration = 300;
const input = z.strictObject({ clientId: z.uuid().optional(), thread: z.uuid().optional(), text: z.string().trim().min(1).max(12000), attachments: z.array(z.uuid()).max(5).optional() });
// Carries on a long order. The message is the one already saved with the job.
const carry = z.strictObject({ continue: z.uuid(), thread: z.uuid() });

export async function POST(req: NextRequest) {
  if (!sameOrigin(req) || !req.headers.get("content-type")?.startsWith("application/json")) return new Response(null, { status: 403 });
  try {
    const ctx = await assistantContext();
    const raw = await req.json().catch(() => null);
    const cancel = z.strictObject({ cancel: z.uuid() }).safeParse(raw);
    if (cancel.success) {
      const id = cancel.data.cancel, user = ctx.scope.userId;
      // A stopped long order keeps its hidden drafts, so Continue can finish them.
      const job = await readJob(ctx.db, user, id);
      const turn = await cancelTurn(ctx.db, user, id, !!job);
      return Response.json({ stopped: job ? await stopJob(ctx.db, user, id) || turn : turn });
    }
    const more = carry.safeParse(raw);
    const body = more.success ? undefined : input.safeParse(raw);
    if (body && !body.success) return Response.json({ error: "Enter a message up to 12,000 characters and attach at most five files." }, { status: 400 });
    let cancelled = false;
    const encoder = new TextEncoder();
    const finished = Promise.withResolvers<void>();
    after(() => finished.promise);
    const stream = new ReadableStream({
      async start(controller) {
        const emit = (event: unknown) => {
          if (!cancelled && !req.signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
        };
        const heartbeat = setInterval(() => emit({ type: "ping" }), 10_000);
        try {
          // A reconnect can happen on another instance. Finish the claimed turn even if its reader leaves.
          const signal = !body || body.data.clientId ? AbortSignal.timeout(260_000) : req.signal;
          if (!body) {
            const { thread, continue: jobId } = more.data!;
            const context = { ...ctx, signal, fileIds: await threadFiles(ctx, thread) };
            await chatThread.run(thread, () => continueTurn(context, jobId, emit));
            return;
          }
          const { thread, attachments, clientId, text } = body.data;
          if (thread && !clientId) throw new AuthzError();
          const context = { ...ctx, attachments, clientId, signal, fileIds: await threadFiles(ctx, thread) };
          await chatThread.run(thread ?? "", () => runTurn(context, text, emit));
        } catch (e) {
          emit({ type: "error", message: toActionError(e).error });
        } finally {
          clearInterval(heartbeat);
          finished.resolve();
          if (!cancelled) controller.close();
        }
      },
      cancel() { cancelled = true; },
    });
    return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no" } });
  } catch (e) {
    return Response.json({ error: toActionError(e).error }, { status: e instanceof RateLimitError ? 429 : e instanceof AuthzError ? 401 : 500 });
  }
}
