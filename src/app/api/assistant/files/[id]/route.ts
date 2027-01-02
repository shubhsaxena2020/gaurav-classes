import { AuthzError } from "@/lib/errors";
import { assistantContext } from "@/server/ai/agent/request";
import { reportsPage, scheduleReports } from "@/server/ai/agent/documents/bulk";
import { download } from "@/server/ai/agent/documents/download";

export const maxDuration = 60;

function fileContext() {
  return assistantContext().catch(error => {
    if (error instanceof AuthzError) return null;
    throw error;
  });
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await fileContext();
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const view = query.get("view") === "1";
  if (ctx && (view || query.has("batch"))) {
    const page = await reportsPage(ctx.db, ctx.scope, id, query.get("batch"), undefined, query.get("zip") === "1");
    if (page) return page;
  }
  const response = ctx && !query.has("batch") ? await download(ctx.db, ctx.scope, id, view) : null;
  return response ?? new Response("This file has expired or you no longer have access. Sign in with the account that made it or ask your centre for a new copy.", {
    status: 404, headers: { "Cache-Control": "private, no-store", "Content-Type": "text/plain; charset=utf-8" },
  });
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return new Response(null, { status: 403 });
  const ctx = await fileContext();
  const action = new URLSearchParams(await request.text()).get("action");
  if (!ctx || (action !== "stop" && action !== "continue")) return new Response(null, { status: 404 });
  const { id } = await params;
  const response = await reportsPage(ctx.db, ctx.scope, id, null, action);
  if (response && action === "continue") await scheduleReports(ctx.db, id, ctx.scope.userId);
  return response ?? new Response(null, { status: 404 });
}
