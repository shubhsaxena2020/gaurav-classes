"use client";

import { useRef } from "react";
import { toast } from "./toast";

type Result = { ok?: boolean; error?: string; message?: string } | void | undefined;

/**
 * The feedback wrapper for a plain server-action form (toggle, remove, approve, mark covered...).
 * The form is pending while the action runs (so SubmitButton / Button inside go busy by themselves), a second submit is
 * ignored, and the outcome is a toast: the action's own `{ ok, message }` / `{ error }` if it returns one, else `success`.
 * An action that redirects keeps working: Next handles the redirect, we only rethrow it.
 */
export function ActionForm({ action, success = "Done", children, ...props }: Omit<React.FormHTMLAttributes<HTMLFormElement>, "action"> & { action: (fd: FormData) => Promise<Result> | Result; success?: string }) {
  const busy = useRef(false);
  return (
    <form
      {...props}
      action={async (fd) => {
        if (busy.current) return;
        busy.current = true;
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
      }}
    >
      {children}
    </form>
  );
}
