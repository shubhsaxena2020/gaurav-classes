"use client";

import { useEffect, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { PageSkeleton } from "@/components/ui/skeleton";

/**
 * Instant page skeleton for sidebar / tab-bar clicks. Why not route `loading.tsx` files: they make Next stream the page, so the HTTP status is
 * committed as 200 before the page can call notFound() or redirect(), which broke every 404 / 403 / redirect status the app (and its tests) rely on.
 * Instead nav-progress marks the click as pending on the client, this component swaps the old page for a skeleton shaped like the target, and the
 * mark is cleared when the route changes (or after 10 s, so a failed navigation never leaves the page blank).
 */
let pending: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function markNavPending(pathname: string) {
  pending = pathname;
  clearTimeout(timer);
  timer = setTimeout(clearNavPending, 10_000);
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
  if (path.startsWith("/dashboard")) return { stats: 6, charts: 2, rows: 2 };
  if (path.startsWith("/reports")) return { stats: 4, charts: 2, rows: 3 };
  if (path.startsWith("/fees")) return { stats: 3, rows: 6 };
  if (path.startsWith("/students")) return { rows: 8 };
  return { rows: 6 };
}

/** Wraps the page area: shows the skeleton while a menu click is pending, the page otherwise. */
export function PendingPage({ children }: { children: React.ReactNode }) {
  const target = useSyncExternalStore(subscribe, () => pending, () => null);
  const pathname = usePathname();
  useEffect(() => clearNavPending(), [pathname]);
  if (target && target !== pathname) return <PageSkeleton {...shape(target)} />;
  return <>{children}</>;
}
