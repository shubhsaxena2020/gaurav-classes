import { chatThread } from "@/server/ai/agent/chat-thread";
import { threadFiles } from "@/server/ai/agent/chat-history";
import { cancelTurn } from "@/server/ai/agent/turn-state";
import { after, type NextRequest } from "next/server";
import { z } from "zod";
import { AuthzError, toActionError } from "@/lib/action";
import { RateLimitError } from "@/lib/rate-limit";
import { sameOrigin } from "@/lib/same-origin";
import { runTurn } from "@/server/ai/agent/loop";
import { assistantContext } from "@/server/ai/agent/request";

export const maxDuration = 300;
const input = z.strictObject({ clientId: z.uuid().optional(), thread: z.uuid().optional(), text: z.string().trim().min(1).max(12000), attachments: z.array(z.uuid()).max(5).optional() });

export async function POST(req: NextRequest) {
  if (!sameOrigin(req) || !req.headers.get("content-type")?.startsWith("application/json")) return new Response(null, { status: 403 });
  try {
    const ctx = await assistantContext();
    const raw = await req.json().catch(() => null);
    const cancel = z.strictObject({ cancel: z.uuid() }).safeParse(raw);
    if (cancel.success) return Response.json({ stopped: await cancelTurn(ctx.db, ctx.scope.userId, cancel.data.cancel) });
    const body = input.safeParse(raw);
    if (!body.success) return Response.json({ error: "Enter a message up to 12,000 characters and attach at most five files." }, { status: 400 });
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
          const signal = body.data.clientId ? AbortSignal.timeout(260_000) : req.signal;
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
