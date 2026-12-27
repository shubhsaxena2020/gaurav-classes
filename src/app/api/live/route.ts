import { getDb } from "@/db";
import { getUser, scopeOf } from "@/lib/auth";
import { liveFeed } from "@/server/live-events";

export async function GET(req: Request) {
  const user = await getUser();
  if (!user) return new Response(null, { status: 401 });
  const after = Number(new URL(req.url).searchParams.get("after"));
  if (!Number.isSafeInteger(after) || after < 0) return new Response(null, { status: 400 });
  return Response.json(await liveFeed(await getDb(), scopeOf(user), after), { headers: { "Cache-Control": "private, no-store" } });
}
