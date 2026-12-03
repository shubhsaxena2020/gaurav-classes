"use client";

import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense } from "react";

/**
 * Thin progress bar along the top edge: starts the moment an in-app link is clicked (so a slow page never feels dead)
 * and finishes when the route changes. Pure listener on document, so no page needs to opt in.
 */
function Bar() {
  const pathname = usePathname();
  const search = useSearchParams()?.toString() ?? "";
  // The bar belongs to the page it was started on; once the route changes it is simply no longer "current".
  const here = pathname + "?" + search;
  const [from, setFrom] = useState<string | null>(null);
  const active = from === here;

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a");
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin) return;
      if (url.pathname === location.pathname && url.search === location.search) return;
      setFrom(location.pathname + "?" + location.search.replace(/^?/, ""));
    }
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  if (!active) return null;
  return (
    <div role="presentation" className="no-print pointer-events-none fixed inset-x-0 top-0 z-[80] h-[3px]" data-testid="nav-progress">
      <div className="nav-bar h-full w-full bg-accent shadow-[0_0_8px_var(--accent)]" />
    </div>
  );
}

export function NavProgress() {
  return (
    <Suspense fallback={null}>
      <Bar />
    </Suspense>
  );
}
