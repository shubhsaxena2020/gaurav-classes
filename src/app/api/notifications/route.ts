import { getDb } from "@/db";
import { getUser } from "@/lib/auth";
import { bellFeed } from "@/server/notifications";

export async function GET() {
  const user = await getUser();
  if (!user) return new Response(null, { status: 401 });
  return Response.json(await bellFeed(await getDb(), user.id), { headers: { "Cache-Control": "private, no-store" } });
}
