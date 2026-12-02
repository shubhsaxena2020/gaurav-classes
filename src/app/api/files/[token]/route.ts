import { NextResponse } from "next/server";
import { rateLimit, USER_LIMITS } from "@/lib/rate-limit";
import { getUser } from "@/lib/auth";
import { resolveDemoFile } from "@/server/storage";

export const dynamic = "force-dynamic";

const MESSAGES = { 400: "Invalid link", 403: "This link was not issued to you", 404: "File not found", 410: "This link has expired. Open the item again to get a new one." } as const;

/** Serves a file for the demo store. The link must be genuine, unexpired and issued to the signed-in user. */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const u = await getUser();
  const noStore = { "Cache-Control": "private, no-store" };
  if (!u) return NextResponse.json({ error: "Sign in required" }, { status: 401, headers: noStore });
  const rl = rateLimit(`u:files:${u.id}`, USER_LIMITS.files.limit, USER_LIMITS.files.windowMs);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { ...noStore, "Retry-After": String(rl.retryAfterSec) } });
  const { token } = await params;
  const r = resolveDemoFile(token, u.id);
  if (r.status !== 200) return NextResponse.json({ error: MESSAGES[r.status] }, { status: r.status, headers: noStore });
  const name = r.key.split("/").pop()?.replace(/[^\w.\-]/g, "_") ?? "file.pdf";
  return new Response(new Uint8Array(r.blob.bytes), {
    headers: { ...noStore, "Content-Type": r.blob.contentType, "Content-Disposition": `${r.disposition}; filename="${name}"`, "X-Content-Type-Options": "nosniff" },
  });
}
