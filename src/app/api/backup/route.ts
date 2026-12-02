import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { audit } from "@/lib/audit";
import { clientIp, requirePerm } from "@/lib/auth";
import { AuthzError } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";
import { sameOrigin } from "@/lib/same-origin";
import { exportBackup } from "@/server/backup";
import { todayIST } from "@/lib/money";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Owner-only full backup: a zip of every table as JSON and CSV, without password hashes or login sessions. POST only. */
export async function POST(req: NextRequest) {
  const noStore = { "Cache-Control": "no-store" };
  if (!sameOrigin(req)) return new NextResponse("Forbidden", { status: 403, headers: noStore });
  let user;
  try {
    user = await requirePerm("backup.export");
  } catch (e) {
    if (e instanceof AuthzError) return NextResponse.json({ error: "Only the owner can download a backup." }, { status: 403, headers: noStore });
    throw e;
  }
  const rl = rateLimit(`backup:${user.id}`, 6, 60 * 60_000);
  if (!rl.ok) return NextResponse.json({ error: "Too many backups. Try again later." }, { status: 429, headers: { ...noStore, "Retry-After": String(rl.retryAfterSec) } });
  const db = await getDb();
  const { zip, counts } = await exportBackup(db);
  await audit(db, { userId: user.id, userName: user.name, action: "backup.export", entity: "backup", details: { tables: Object.keys(counts).length, rows: Object.values(counts).reduce((a, b) => a + b, 0) }, ip: await clientIp() });
  const day = todayIST();
  return new Response(new Uint8Array(zip), {
    headers: { ...noStore, "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="gaurav-classes-backup-${day}.zip"`, "X-Content-Type-Options": "nosniff" },
  });
}
