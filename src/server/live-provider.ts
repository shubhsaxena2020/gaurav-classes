import { isDemoMode } from "@/db";
import { UserError } from "@/lib/errors";

// Only the local test harness installs an in-process provider. Demo has no network fallback.
const standIn = () => process.env.NODE_ENV !== "production" &&
  (globalThis as { liveProviderFixture?: typeof fetch }).liveProviderFixture;

export function demoLive() {
  return isDemoMode() && !standIn();
}

export function liveFetch(url: string, init: RequestInit) {
  if (!isDemoMode()) return fetch(url, init);
  const fixture = standIn();
  if (!fixture) throw new UserError("Demo mode keeps Google and WhatsApp offline.");
  return fixture(url, init);
}
