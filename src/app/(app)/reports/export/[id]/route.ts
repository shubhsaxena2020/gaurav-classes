import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { can } from "@/lib/permissions";
import { getUser, scopeOf } from "@/lib/auth";
import { getExportFile } from "@/server/report-export";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Download of a big export built by the jobs queue. Only the person who asked can fetch it; once retention has purged it, it is simply gone (404). */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const noStore = { "Cache-Control": "private, no-store" };
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "Sign in required" }, { status: 401, headers: noStore });
  if (!can(u.role, "reports.view")) return NextResponse.json({ error: "Not allowed" }, { status: 403, headers: noStore });
  const { id } = await ctx.params;
  const f = await getExportFile(await getDb(), u.id, id, scopeOf(u));
  if (!f) return NextResponse.json({ error: "Not found. The file may have expired; ask for the report again." }, { status: 404, headers: noStore });
  const body = Readable.toWeb(Readable.from([f.data]).pipe(createGunzip())) as unknown as ReadableStream<Uint8Array>;
  return new Response(body, { headers: { ...noStore, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${f.filename}"` } });
}
