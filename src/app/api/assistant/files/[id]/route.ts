import { getDb } from "@/db";
import { getUser, scopeOf } from "@/lib/auth";
import { download } from "@/server/ai/agent/documents/download";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const u = await getUser();
  const response = u && await download(await getDb(), scopeOf(u), (await params).id, new URL(request.url).searchParams.get("view") === "1");
  return response ?? new Response("This file has expired or is unavailable. Return to the chat and choose Make it again.", {
    status: 404, headers: { "Cache-Control": "private, no-store", "Content-Type": "text/plain; charset=utf-8" },
  });
}
