"use client";

import { useRef, useSyncExternalStore } from "react";
import { toast } from "./toast";

type Result = { ok?: boolean; error?: string; message?: string } | void | undefined;

/**
 * The feedback wrapper for a plain server-action form (toggle, remove, approve, mark covered...).
 * The form is pending while the action runs (so SubmitButton / Button inside go busy by themselves), a second submit is
 * ignored, and the outcome is a toast: the action's own `{ ok, message }` / `{ error }` if it returns one, else `success`.
 * An action that redirects keeps working: Next handles the redirect, we only rethrow it.
 * Before the page has hydrated (or with JavaScript off) the form posts to the server action itself, so it still works as a plain form.
 */
export function ActionForm({ action, success = "Done", onStart, children, ...props }: Omit<React.FormHTMLAttributes<HTMLFormElement>, "action"> & { action: (fd: FormData) => Promise<Result> | Result; success?: string; /** Runs first, inside the transition: put a useOptimistic update here (never for money). */ onStart?: () => void }) {
  const busy = useRef(false);
  const hydrated = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const wrapped = async (fd: FormData) => {
    if (busy.current) return;
    busy.current = true;
    onStart?.();
    try {
      const r = await action(fd);
      if (r && r.error) toast.error(r.error);
      else toast.success(r && r.message ? r.message : success);
    } catch (e) {
      if (e && typeof e === "object" && "digest" in e && String((e as { digest: unknown }).digest).startsWith("NEXT_")) throw e;
      toast.error("That did not go through. Check your connection and try again.");
    } finally {
      busy.current = false;
    }
  };
  return (
    <form {...props} action={hydrated ? wrapped : (action as (fd: FormData) => void)}>
      {children}
    </form>
  );
}
