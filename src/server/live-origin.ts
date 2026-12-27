import { headers } from "next/headers";

export async function liveOrigin() {
  const h = await headers();
  const host = h.get("host");
  const protocol = h.get("x-forwarded-proto") === "http" ? "http" : "https";
  return new URL(process.env.LIVE_ORIGIN || protocol + "://" + host).origin;
}
