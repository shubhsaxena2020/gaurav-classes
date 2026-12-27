import { getDb } from "@/db";
import { getUser, scopeOf } from "@/lib/auth";
import { kickLiveChecks } from "@/server/kick";
import { bellFeed } from "@/server/notifications";

export async function GET() {
  const user = await getUser();
  if (!user) return new Response(null, { status: 401 });
  kickLiveChecks(scopeOf(user));
  return Response.json(await bellFeed(await getDb(), user.id), { headers: { "Cache-Control": "private, no-store" } });
}
