import { getDb } from "@/db";
import { getUser, scopeOf } from "@/lib/auth";
import { reportsPage, scheduleReports } from "@/server/ai/agent/documents/bulk";
import { download } from "@/server/ai/agent/documents/download";

export const maxDuration = 60;

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const u = await getUser();
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const view = query.get("view") === "1";
  if (u && (view || query.has("batch"))) {
    const page = await reportsPage(await getDb(), scopeOf(u), id, query.get("batch"), undefined, query.get("zip") === "1");
    if (page) return page;
  }
  const response = u && !query.has("batch") ? await download(await getDb(), scopeOf(u), id, view) : null;
  return response ?? new Response("This file has expired or you no longer have access. Sign in with the account that made it or ask your centre for a new copy.", {
    status: 404, headers: { "Cache-Control": "private, no-store", "Content-Type": "text/plain; charset=utf-8" },
  });
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return new Response(null, { status: 403 });
  const u = await getUser();
  const action = new URLSearchParams(await request.text()).get("action");
  if (!u || (action !== "stop" && action !== "continue")) return new Response(null, { status: 404 });
  const { id } = await params;
  const db = await getDb();
  const response = await reportsPage(db, scopeOf(u), id, null, action);
  if (response && action === "continue") await scheduleReports(db, id, u.id);
  return response ?? new Response(null, { status: 404 });
}
