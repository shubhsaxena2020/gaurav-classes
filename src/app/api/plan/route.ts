import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { getDb } from "@/db";
import { getUser, scopeOf } from "@/lib/auth";
import { AuthzError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { rateLimit } from "@/lib/rate-limit";
import { sameOrigin } from "@/lib/same-origin";
import { listBranches } from "@/server/branches";
import { savePlanAnswer } from "@/server/plan";

export async function POST(req: NextRequest) {
  const user = await getUser();
  if (!user || !can(user.role, "plan.manage") || !sameOrigin(req)) return new NextResponse(null, { status: 404 });
  if (!rateLimit("plan:" + user.id, 120, 60_000).ok) return new NextResponse(null, { status: 429 });
  const db = await getDb();
  const scope = scopeOf(user);
  const [centre] = await listBranches(db, scope);
  if (!centre || req.headers.get("x-plan-centre") !== centre.id) return new NextResponse(null, { status: 404 });
  try {
    const input = await req.json();
    const result = await savePlanAnswer(db, scope, centre.id, input);
    return NextResponse.json(result, { status: result.conflict ? 409 : 200 });
  } catch (e) {
    if (e instanceof AuthzError) return new NextResponse(null, { status: 404 });
    if (e instanceof ZodError || e instanceof SyntaxError) return new NextResponse(null, { status: 400 });
    throw e;
  }
}
