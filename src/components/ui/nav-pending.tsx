"use client";

import { useEffect, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { PageSkeleton } from "@/components/ui/skeleton";

/**
 * Instant page skeleton for internal page links. Why not route `loading.tsx` files: they make Next stream the page, so the HTTP status is
 * committed as 200 before the page can call notFound() or redirect(), which broke every 404 / 403 / redirect status the app (and its tests) rely on.
 * Instead nav-progress marks the click as pending on the client, this component swaps the old page for a skeleton shaped like the target, and the
 * mark is cleared when the route changes (or after 45 s; nav-progress offers "Try again" long before that).
 */
let pending: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function markNavPending(pathname: string) {
  pending = pathname;
  clearTimeout(timer);
  timer = setTimeout(clearNavPending, 45_000);
  emit();
}
export function clearNavPending() {
  if (pending === null) return;
  pending = null;
  clearTimeout(timer);
  emit();
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));

function shape(path: string) {
  if (path === "/dashboard" || path === "/portal") return { stats: 4, charts: 2, rows: 3 };
  if (path === "/reports") return { charts: 4, rows: 4 };
  if (path === "/home") return { stats: 2, rows: 5 };
  if (path === "/live" || path.endsWith("/results")) return { stats: 4, rows: 7 };
  if (path.endsWith("/fees") || path.startsWith("/students/")) return { stats: 3, rows: 5 };
  if (path.startsWith("/receipts/")) return { rows: 7, narrow: true };
  if (path === "/assistant") return { rows: 2, narrow: true, conversation: true };
  if (path === "/attendance" || path === "/products") return { cards: 8, rows: 0 };
  if (path === "/timetable" || path === "/calendar/week") return { week: true, rows: 0 };
  return { rows: 9 };
}

/** Wraps the page area: shows the skeleton while a menu click is pending, the page otherwise. */
export function PendingPage({ children }: { children: React.ReactNode }) {
  const target = useSyncExternalStore(subscribe, () => pending, () => null);
  const pathname = usePathname();
  useEffect(() => clearNavPending(), [pathname]);
  if (target && target !== pathname) return <PageSkeleton {...shape(target)} />;
  return <>{children}</>;
}
