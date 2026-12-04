"use client";

import { useEffect, useRef } from "react";
import { TriangleAlert } from "lucide-react";
import { toast } from "./toast";

type State = { error?: string; message?: string; ok?: boolean };

/** Toasts a useActionState result once: success always, an error only when `errors` is set (otherwise the form shows it inline). */
export function useResultToast(state: State, errors = false) {
  const last = useRef<unknown>(null);
  useEffect(() => {
    if (last.current === state) return;
    last.current = state;
    if (state.ok && state.message) toast.success(state.message);
    else if (errors && state.error) toast.error(state.error);
  }, [state, errors]);
}

/**
 * Result of a useActionState form. Success becomes a toast (announced to screen readers); an error stays inline next to
 * the fields it belongs to, with role=alert. One toast per result, not per render.
 */
export function FormMessage({ state }: { state: State }) {
  useResultToast(state);
  if (state.error)
    return (
      <p role="alert" className="flex items-start gap-2 rounded-lg border border-bad/25 bg-bad-tint px-3 py-2 text-sm font-medium text-bad">
        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>{state.error}</span>
      </p>
    );
  return null;
}
