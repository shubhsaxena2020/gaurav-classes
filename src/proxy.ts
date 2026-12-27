import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic gate only (cookie present). Real authorisation is enforced server-side in every
 * page, route handler and server action via requirePath/requirePerm.
 */
export function proxy(req: NextRequest) {
  if (!req.cookies.has("gc_session")) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    url.searchParams.set("next", req.nextUrl.pathname);
    return NextResponse.redirect(url);
  }
  const headers = new Headers(req.headers);
  headers.delete("x-class-return");
  if (/^\/classes\/[\da-f-]{36}$/i.test(req.nextUrl.pathname)) headers.set("x-class-return", req.nextUrl.pathname);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/classes/:path*", "/dashboard/:path*", "/branches/:path*", "/centre/:path*", "/staff/:path*", "/audit/:path*", "/portal/:path*", "/programmes/:path*", "/batches/:path*", "/students/:path*", "/admissions/:path*", "/fees/:path*", "/receipts/:path*", "/attendance/:path*", "/timetable/:path*", "/content/:path*", "/learn/:path*", "/tests/:path*", "/parent/:path*", "/announcements/:path*", "/inbox/:path*", "/requests/:path*", "/approvals/:path*", "/notifications/:path*", "/notes/:path*", "/reports/:path*", "/ai/:path*", "/backup/:path*", "/system/:path*", "/home"],
};
