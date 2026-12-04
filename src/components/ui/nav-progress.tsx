"use client";

import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { markNavPending } from "@/components/ui/nav-pending";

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
      setFrom(location.pathname + "?" + location.search.slice(1));
      // Menu clicks (sidebar, phone tabs) also swap the page for a skeleton at once; see nav-pending.tsx.
      if (a.closest("nav") && url.pathname !== location.pathname && !url.pathname.startsWith("/api/") && url.pathname !== "/home") markNavPending(url.pathname);
    }
    // Plain <form method="post"> (route handlers, uploads): the browser leaves the page, so show the bar and mark the pressed
    // button busy. React-driven forms call preventDefault first, so they are left to Button / ActionForm.
    const marked: HTMLElement[] = [];
    function onSubmit(e: SubmitEvent) {
      if (e.defaultPrevented) return;
      setFrom(location.pathname + "?" + location.search.slice(1));
      const b = e.submitter as HTMLElement | null;
      if (!b) return;
      setTimeout(() => {
        b.setAttribute("aria-busy", "true");
        b.classList.add("gc-busy");
        (b as HTMLButtonElement).disabled = true;
        marked.push(b);
      }, 0);
    }
    function onShow(e: PageTransitionEvent) {
      if (!e.persisted) return;
      for (const b of marked.splice(0)) {
        b.removeAttribute("aria-busy");
        b.classList.remove("gc-busy");
        (b as HTMLButtonElement).disabled = false;
      }
      setFrom(null);
    }
    // Capture phase: next/link calls preventDefault() in React's handler, which runs before a bubbling listener on document,
    // so a bubbling listener always saw defaultPrevented and the bar never showed for in-app links (found in R4a).
    document.addEventListener("click", onClick, true);
    document.addEventListener("submit", onSubmit);
    window.addEventListener("pageshow", onShow);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("submit", onSubmit);
      window.removeEventListener("pageshow", onShow);
    };
  }, []);

  if (!active) return null;
  return (
    <div role="presentation" className="no-print pointer-events-none fixed inset-x-0 top-0 z-[80] h-[3px]" data-testid="nav-progress">
      <div className="nav-bar h-full w-full bg-brand" />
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
