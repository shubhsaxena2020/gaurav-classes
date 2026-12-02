"use client";

import { useEffect } from "react";

/** Registers the service worker (production only). The worker caches nothing but the offline page and icons. */
export function PwaRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    // After the page has loaded and the browser is idle, so installing the worker never competes with first paint or hydration.
    const register = () => {
      const run = () => navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
      if ("requestIdleCallback" in window) window.requestIdleCallback(run, { timeout: 5000 });
      else setTimeout(run, 2000);
    };
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
  }, []);
  return null;
}
