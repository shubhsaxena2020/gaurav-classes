import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { can } from "@/lib/permissions";
import { clientIp, getUser, scopeOf } from "@/lib/auth";
import { UserError } from "@/lib/errors";
import { isReportKind } from "@/server/reports";
import { auditExport, csvStream, EXPORT_INLINE_MAX_ROWS, EXPORT_MAX_ROWS, isBig, planExport, requestExport } from "@/server/report-export";
import { isUuid } from "@/server/access";
import { inScope } from "@/server/scope";
import { kickDrain } from "@/server/kick";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * CSV download for the reports. Admins only, scoped to their branches, and every export is written to the audit log.
 * Up to EXPORT_INLINE_MAX_ROWS rows the CSV is STREAMED: rows are read from the database a thousand at a time and sent as they arrive, so memory stays flat.
 * A bigger report (or one asked for with &background=1, the "Prepare in background" link) is queued on the jobs queue: 303 back to the reports page, where the file
 * shows up when ready and is kept for a few days.
 */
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
  const testId = q.get("test");
  const params = { kind, from: q.get("from") ?? undefined, to: q.get("to") ?? undefined, month: q.get("month") ?? undefined, branchId, testId: testId && isUuid(testId) ? testId : undefined };
  try {
    const db = await getDb();
    const plan = await planExport(db, scope, params);
    if (plan.rows > EXPORT_MAX_ROWS) return NextResponse.json({ error: "That report has too many rows. Pick a shorter date range or one branch." }, { status: 400, headers: noStore });
    if (q.get("background") === "1" || isBig(plan.rows, EXPORT_INLINE_MAX_ROWS)) {
      await requestExport(db, scope, params, plan, await clientIp());
      kickDrain({ always: true });
      return NextResponse.redirect(new URL(`/reports?r=${kind}&queued=1`, req.url), { status: 303, headers: noStore });
    }
    await auditExport(db, scope, params, plan.rows, await clientIp());
    return new Response(csvStream(plan), { headers: { ...noStore, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${plan.filename}"`, "X-Accel-Buffering": "no" } });
  } catch (e) {
    if (e instanceof UserError) return NextResponse.json({ error: e.message }, { status: 400, headers: noStore });
    throw e;
  }
}
