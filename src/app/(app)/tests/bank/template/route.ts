import { NextResponse } from "next/server";
import { getUser } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { CSV_TEMPLATE } from "@/server/tests-core";

export const dynamic = "force-dynamic";

/** The question import template (staff only). */
export async function GET() {
  const u = await getUser();
  if (!u || !can(u.role, "tests.manage")) return new NextResponse("Not allowed", { status: 403 });
  return new NextResponse(CSV_TEMPLATE, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="question-import-template.csv"', "Cache-Control": "no-store" } });
}
