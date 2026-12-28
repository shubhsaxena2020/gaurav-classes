import { AuthzError } from "@/lib/errors";
import { assistantContext } from "@/server/ai/agent/request";
import { download } from "@/server/ai/agent/documents/download";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await assistantContext().catch(error => {
    if (error instanceof AuthzError) return null;
    throw error;
  });
  const response = ctx && await download(ctx.db, ctx.scope, (await params).id, new URL(request.url).searchParams.get("view") === "1");
  return response ?? new Response("This file has expired or is unavailable. Return to the chat and choose Make it again.", {
    status: 404, headers: { "Cache-Control": "private, no-store", "Content-Type": "text/plain; charset=utf-8" },
  });
}
