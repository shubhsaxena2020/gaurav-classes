import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { rateLimit, USER_LIMITS } from "@/lib/rate-limit";
import { getUser, scopeOf } from "@/lib/auth";
import { documentLink } from "@/server/documents";

export const dynamic = "force-dynamic";

/** Opens a locker document: the student, a parent linked to that student, or an admin of the student's branch. Anyone else gets a plain 404 (the document's existence is not revealed). The redirect expires in 10 minutes. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const noStore = { "Cache-Control": "private, no-store" };
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "Sign in required" }, { status: 401, headers: noStore });
  const rl = rateLimit(`u:files:${u.id}`, USER_LIMITS.files.limit, USER_LIMITS.files.windowMs);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { ...noStore, "Retry-After": String(rl.retryAfterSec) } });
  const { id } = await params;
  const link = await documentLink(await getDb(), { id: u.id, role: u.role }, scopeOf(u), id);
  if (!link) return NextResponse.json({ error: "Not found" }, { status: 404, headers: noStore });
  const res = NextResponse.redirect(new URL(link.url, req.url), 302);
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}
