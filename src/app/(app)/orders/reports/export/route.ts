import { getDb } from "@/db";
import { audit } from "@/lib/audit";
import { getUser, scopeOf, clientIp } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { toCsv } from "@/lib/csv";
import { UserError } from "@/lib/errors";
import { storeReport } from "@/server/store-reports";
import { centre } from "@/server/store-products";

export async function GET(req: Request) {
  const user = await getUser();
  if (!user || !can(user.role, "store.manage")) return new Response("Forbidden", { status: 403 });
  const db = await getDb();
  const scope = scopeOf(user);
  try {
    const report = await storeReport(db, scope, Object.fromEntries(new URL(req.url).searchParams));
    await audit(db, { ...scope, branchId: (await centre(db,scope)).id, ip: await clientIp(), action: "store.export", entity: report.kind, details: { rows: report.rows.length } });
    return new Response("\uFEFF" + toCsv(report.headers,report.rows), { headers: {
      "Cache-Control": "private, no-store", "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="store-' + report.kind + '.csv"',
    } });
  } catch (e) {
    if (e instanceof UserError) return new Response(e.message, { status: 400 });
    throw e;
  }
}
