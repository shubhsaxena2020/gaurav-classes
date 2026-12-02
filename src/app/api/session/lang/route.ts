import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { LOCALE_COOKIE } from "@/lib/i18n";
import { safeBack, sameOrigin } from "@/lib/same-origin";
import { SESSION_COOKIE, userFromToken } from "@/server/session-user";

/** Language toggle for the plain (no-JavaScript) home page: same effect as the toggle's server action. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return new NextResponse("Forbidden", { status: 403 });
  const fd = await req.formData();
  const lang = fd.get("lang") === "hi" ? "hi" : "en";
  const res = NextResponse.redirect(new URL(safeBack(fd.get("back"), "/home"), req.url), 303);
  res.cookies.set(LOCALE_COOKIE, lang, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  const u = await userFromToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (u) await (await getDb()).update(users).set({ locale: lang }).where(eq(users.id, u.id));
  return res;
}
