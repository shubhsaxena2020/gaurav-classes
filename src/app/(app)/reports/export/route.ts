import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { can } from "@/lib/permissions";
import { clientIp, getUser, scopeOf } from "@/lib/auth";
import { UserError } from "@/lib/errors";
import { exportCsv, isReportKind } from "@/server/reports";
import { isUuid } from "@/server/access";
import { inScope } from "@/server/scope";

export const dynamic = "force-dynamic";

/** CSV download for the three reports. Admins only, scoped to their branches, and every export is written to the audit log. */
export async function GET(req: NextRequest) {
  const noStore = { "Cache-Control": "private, no-store" };
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "Sign in required" }, { status: 401, headers: noStore });
  if (!can(u.role, "reports.view")) return NextResponse.json({ error: "Not allowed" }, { status: 403, headers: noStore });
  const q = req.nextUrl.searchParams;
  const kind = q.get("kind");
  if (!isReportKind(kind)) return NextResponse.json({ error: "Unknown report" }, { status: 400, headers: noStore });
  const scope = scopeOf(u);
  const branch = q.get("branch");
  const branchId = branch && isUuid(branch) && inScope(scope, branch) ? branch : undefined;
  try {
    const r = await exportCsv(await getDb(), scope, { kind, from: q.get("from") ?? undefined, to: q.get("to") ?? undefined, month: q.get("month") ?? undefined, branchId }, await clientIp());
    return new Response("﻿" + r.csv, { headers: { ...noStore, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${r.filename}"` } });
  } catch (e) {
    if (e instanceof UserError) return NextResponse.json({ error: e.message }, { status: 400, headers: noStore });
    throw e;
  }
}
