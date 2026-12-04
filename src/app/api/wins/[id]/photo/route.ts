import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { getUser, scopeOf } from "@/lib/auth";
import { rateLimit } from "@/lib/rate-limit";
import { readWinPhoto, winPhoto } from "@/server/wins";

export const dynamic = "force-dynamic";

/**
 * The photo of a win. A win marked for the public page is public (that is the point of the public results page); any other photo needs a signed-in viewer who
 * may see that win (see winPhoto). Anyone else gets a plain 404, so a guessed id reveals nothing. The bytes are read on the server, so no storage link ever
 * reaches the browser.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ip = (req.headers.get("x-forwarded-for")?.split(",")[0] ?? req.headers.get("x-real-ip") ?? "unknown").trim();
  const rl = rateLimit(`ip:winphoto:${ip}`, 240, 60_000);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } });
  const { id } = await params;
  const u = await getUser();
  const file = await winPhoto(await getDb(), u ? { id: u.id, role: u.role } : null, u ? scopeOf(u) : null, id);
  const bytes = file ? await readWinPhoto(file).catch(() => null) : null;
  if (!file || !bytes) return NextResponse.json({ error: "Not found" }, { status: 404, headers: { "Cache-Control": "private, no-store" } });
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": file.contentType,
      "Content-Disposition": 'inline; filename="photo"',
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": file.isPublic ? "public, max-age=300" : "private, max-age=300",
    },
  });
}
