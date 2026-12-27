import { headers } from "next/headers";

export async function liveOrigin() {
  if (process.env.LIVE_ORIGIN) return new URL(process.env.LIVE_ORIGIN).origin;
  const h = await headers();
  const host = h.get("host");
  const protocol = h.get("x-forwarded-proto") === "http" ? "http" : "https";
  return new URL(protocol + "://" + host).origin;
}
