import { NextResponse, type NextRequest } from "next/server";
import { rateLimit, USER_LIMITS } from "@/lib/rate-limit";
import { getDb } from "@/db";
import { clientIp, getUser, scopeOf } from "@/lib/auth";
import { fileLinkFor } from "@/server/content";

export const dynamic = "force-dynamic";

/**
 * Entry point for notes and DPP files. Checks the signed-in user's right to the item (enrolment, published, download flag),
 * logs the access, then redirects to a link that expires in 10 minutes. Anything the user may not open is a plain 404,
 * so the existence of other batches' items is not revealed.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "Sign in required" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  const rl = rateLimit(`u:files:${u.id}`, USER_LIMITS.files.limit, USER_LIMITS.files.windowMs);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(rl.retryAfterSec) } });
  const { id } = await params;
  const disposition = req.nextUrl.searchParams.get("d") === "attachment" ? "attachment" : "inline";
  const link = await fileLinkFor(await getDb(), { id: u.id, name: u.name, role: u.role, branchIds: u.branchIds }, scopeOf(u), id, disposition, await clientIp());
  if (!link) return NextResponse.json({ error: "Not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  // The reader's CSP permits same-origin files only. Fetch solely the store-generated signed URL.
  if (disposition === "inline" && req.nextUrl.searchParams.has("preview") && link.url.startsWith("https://")) {
    const file = await fetch(link.url, { cache: "no-store", redirect: "error" });
    if (!file.ok) return new Response(null, { status: 404 });
    return new Response(file.body, { headers: { "Content-Type": file.headers.get("content-type") ?? "application/octet-stream", "Cache-Control": "private, no-store" } });
  }
  const res = NextResponse.redirect(new URL(link.url, req.url), 302);
  res.headers.set("Cache-Control", "no-store");
  return res;
}
