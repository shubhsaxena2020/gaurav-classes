import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { rateLimit, USER_LIMITS } from "@/lib/rate-limit";
import { getUser, scopeOf } from "@/lib/auth";
import { noteFileLink } from "@/server/notes";

export const dynamic = "force-dynamic";

/**
 * Opens a student note. The owner can always open their own; a classmate only once a teacher shared it with their batch;
 * staff only notes someone asked to share, in batches they work with. Anything else is a plain 404, so a private note's
 * existence is not revealed. The redirect target expires in 10 minutes.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const noStore = { "Cache-Control": "private, no-store" };
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "Sign in required" }, { status: 401, headers: noStore });
  const rl = rateLimit(`u:files:${u.id}`, USER_LIMITS.files.limit, USER_LIMITS.files.windowMs);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { ...noStore, "Retry-After": String(rl.retryAfterSec) } });
  const { id } = await params;
  const link = await noteFileLink(await getDb(), { id: u.id, role: u.role }, scopeOf(u), id);
  if (!link) return NextResponse.json({ error: "Not found" }, { status: 404, headers: noStore });
  const res = NextResponse.redirect(new URL(link.url, req.url), 302);
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}
