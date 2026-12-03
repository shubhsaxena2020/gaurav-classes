import { NextResponse, type NextRequest } from "next/server";
import { safeBack, sameOrigin } from "@/lib/same-origin";
import { THEME_COOKIE } from "@/lib/theme";

/** Plain-form theme switch for the pages that ship no JavaScript (the student home): remembers light or dark and goes back. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return new NextResponse("Forbidden", { status: 403 });
  const fd = await req.formData();
  const v = String(fd.get("theme") ?? "");
  const res = NextResponse.redirect(new URL(safeBack(fd.get("back"), "/home"), req.url), 303);
  if (v === "light" || v === "dark") res.cookies.set(THEME_COOKIE, v, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  else res.cookies.delete(THEME_COOKIE);
  return res;
}
