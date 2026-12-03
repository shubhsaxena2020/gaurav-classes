"use client";

import { useEffect, useRef } from "react";
import { toast } from "./toast";

/**
 * Result of a useActionState form. Success becomes a toast (announced to screen readers); an error stays inline next to
 * the fields it belongs to, with role=alert. One toast per result, not per render.
 */
export function FormMessage({ state }: { state: { error?: string; message?: string; ok?: boolean } }) {
  const last = useRef<unknown>(null);
  useEffect(() => {
    if (last.current === state) return;
    last.current = state;
    if (state.ok && state.message) toast.success(state.message);
  }, [state]);
  if (state.error)
    return (
      <p role="alert" className="rounded-lg border border-bad/25 bg-bad-tint px-3 py-2 text-sm font-medium text-bad">
        {state.error}
      </p>
    );
  return null;
}
