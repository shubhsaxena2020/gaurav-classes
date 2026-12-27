"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import type { liveEvents } from "@/db/schema";
export type EventRow = { id: number; kind: string; createdAt: string | Date; payload: typeof liveEvents.$inferSelect.payload };

/** One timer per screen. Keep the reception display responsive even without pointer input. */
export function useLive(initial: number, wall = false) {
  const router = useRouter();
  const [offline, setOffline] = useState(false);
  const [incoming, setIncoming] = useState<EventRow[]>([]);
  useEffect(() => {
    let cursor = initial, idle = 0, failures = 0, timer = 0, stopped = false, busy = false;
    let lastRefresh = Date.now();
    async function poll() {
      if (document.hidden || stopped || busy) return;
      busy = true;
      try {
        const res = await fetch("/api/live?after=" + cursor, { cache: "no-store", signal: AbortSignal.timeout(8000) });
        if (!res.ok) throw Error();
        const data: EventRow[] = await res.json();
        if (stopped) return;
        failures = 0;
        setOffline(false);
        idle = data.length ? 0 : idle + 1;
        // Paint committed events immediately, while the server recomputes totals.
        if (wall && data.length) setIncoming(previous => [...data.slice().reverse(), ...previous].slice(0, 12));
        if (data.length || (wall && Date.now() - lastRefresh >= 15000)) {
          cursor = data.at(-1)?.id ?? cursor;
          lastRefresh = Date.now();
          router.refresh();
        }
      } catch {
        failures++;
        if (!stopped && failures >= 2) setOffline(true);
      } finally {
        busy = false;
        if (!stopped && !document.hidden) timer = window.setTimeout(poll, failures ? Math.min(30000, 3000 * 2 ** failures) : !wall && idle > 20 ? 12000 : 3000);
      }
    }
    const resume = () => { clearTimeout(timer); idle = 0; void poll(); };
    document.addEventListener("visibilitychange", resume);
    timer = window.setTimeout(poll, 3000);
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener("visibilitychange", resume); };
  }, [initial, router, wall]);
  return { offline, incoming };
}

export function FeedRefresh({ cursor }: { cursor: number }) {
  const { offline } = useLive(cursor);
  return offline ? <p role="status" className="text-sm text-warn">Updates paused. Reconnecting…</p> : null;
}
