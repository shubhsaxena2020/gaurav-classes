"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { clearNavPending, markNavPending } from "@/components/ui/nav-pending";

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
  const [slow, setSlow] = useState(false);
  const target = useRef("");
  const active = from === here;

  // On a weak connection the request can stall for many seconds. Say so and offer a way forward instead of looking dead.
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setSlow(true), 4000);
    return () => { clearTimeout(timer); setSlow(false); };
  }, [active]);

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a");
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin) return;
      if (url.pathname === location.pathname && url.search === location.search) return;
      setFrom(location.pathname + "?" + location.search.slice(1));
      target.current = url.href;
      // Keep filters in place. Downloads and handlers can return a file without changing routes.
      if (url.pathname !== location.pathname && !url.pathname.startsWith("/api/") &&
          !/\/(export|download|file|print)(\/|$)/.test(url.pathname)) markNavPending(url.pathname);
    }
    // Plain <form method="post"> (route handlers, uploads): the browser leaves the page, so show the bar and mark the pressed
    // button busy. React-driven forms call preventDefault first, so they are left to Button / ActionForm.
    const marked: HTMLElement[] = [];
    function onSubmit(e: SubmitEvent) {
      if (e.defaultPrevented) return;
      target.current = "";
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
      clearNavPending();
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
    <>
      <div role="presentation" className="no-print pointer-events-none fixed inset-x-0 top-0 z-[80] h-[3px]" data-testid="nav-progress">
        <div className="nav-bar h-full w-full bg-brand" />
      </div>
      {slow && (
        <div role="status" className="no-print fixed inset-x-0 top-3 z-[80] mx-auto flex w-fit max-w-[calc(100vw-2rem)] items-center gap-3 rounded-full border border-line bg-surface px-4 py-2 text-sm font-medium shadow-card">
          The internet is slow. Still loading…
          <button type="button" className="min-h-9 font-bold text-brand underline" onClick={() => location.assign(target.current || location.href)}>Try again</button>
        </div>
      )}
    </>
  );
}

export function NavProgress() {
  return (
    <Suspense fallback={null}>
      <Bar />
    </Suspense>
  );
}
