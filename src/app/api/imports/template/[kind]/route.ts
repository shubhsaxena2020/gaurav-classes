import { NextResponse, type NextRequest } from "next/server";
import { can } from "@/lib/permissions";
import { isImportKind } from "@/server/import-kinds";
import { templateCsv } from "@/server/imports";
import { SESSION_COOKIE, userFromToken } from "@/server/session-user";

export const dynamic = "force-dynamic";

/** A CSV template (header plus two sample rows) for one kind of import. Opens correctly in Excel (UTF-8 with a BOM). */
export async function GET(req: NextRequest, ctx: { params: Promise<{ kind: string }> }) {
  const u = await userFromToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!u) return NextResponse.redirect(new URL("/login", req.url), 303);
  if (!can(u.role, "imports.manage")) return new NextResponse("Forbidden", { status: 403 });
  const { kind } = await ctx.params;
  if (!isImportKind(kind)) return new NextResponse("Not found", { status: 404 });
  return new Response(templateCsv(kind), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${kind}-template.csv"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
