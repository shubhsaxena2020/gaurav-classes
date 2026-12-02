import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { scopeOf } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { errorReportCsv } from "@/server/imports";
import { SESSION_COOKIE, userFromToken } from "@/server/session-user";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** The per-row error report of one import as a CSV (row, column, reason, then the row's own values). Only for imports in the caller's branches. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await userFromToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!u) return NextResponse.redirect(new URL("/login", req.url), 303);
  if (!can(u.role, "imports.manage")) return new NextResponse("Forbidden", { status: 403 });
  const { id } = await ctx.params;
  const rep = await errorReportCsv(await getDb(), scopeOf(u), id);
  if (!rep) return new NextResponse("Not found", { status: 404 });
  return new Response(rep.csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${rep.name}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
