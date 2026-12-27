"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import { ConfirmDialog } from "./dialog";
import Link from "./link";
import { toast } from "./toast";

type Result = { billId?: string; ok?: boolean; error?: string; message?: string } | void | undefined;

/**
 * The feedback wrapper for a plain server-action form (toggle, remove, approve, mark covered...).
 * The form is pending while the action runs (so SubmitButton / Button inside go busy by themselves), a second submit is
 * ignored, and the outcome is a toast: the action's own `{ ok, message }` / `{ error }` if it returns one, else `success`.
 * An action that redirects keeps working: Next handles the redirect, we only rethrow it.
 * Before the page has hydrated (or with JavaScript off) the form posts to the server action itself, so it still works as a plain form.
 * `confirm` asks first in a dialog (use it for deletes).
 */
export function ActionForm({
  action,
  success = "Done",
  onStart,
  confirm,
  children,
  ...props
}: Omit<React.FormHTMLAttributes<HTMLFormElement>, "action"> & {
  action: (fd: FormData) => Promise<Result> | Result;
  success?: string;
  /** Runs first, inside the transition: put a useOptimistic update here (never for money). */
  onStart?: () => void;
  confirm?: { title: string; body?: string; label?: string };
}) {
  const busy = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const confirmed = useRef(false);
  const [conflict, setConflict] = useState<{ id: string; message: string }>();
  const [asking, setAsking] = useState(false);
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
      setConflict(undefined);
      if (r && r.error && r.billId) setConflict({ id: r.billId, message: r.error });
      else if (r && r.error) toast.error(r.error);
      else toast.success(r && r.message ? r.message : success);
    } catch (e) {
      if (e && typeof e === "object" && "digest" in e && String((e as { digest: unknown }).digest).startsWith("NEXT_")) throw e;
      toast.error("That did not go through. Check your connection and try again.");
    } finally {
      busy.current = false;
    }
  };
  return (
    <>
      <form
        {...props}
        ref={form}
        action={hydrated ? wrapped : (action as (fd: FormData) => void)}
        onSubmit={(e) => {
          props.onSubmit?.(e);
          if (confirm && hydrated && !confirmed.current) {
            e.preventDefault();
            setAsking(true);
          }
          confirmed.current = false;
        }}
      >
        {children}
        {conflict && <p role="alert">{conflict.message} <Link href={"/bills/" + conflict.id}>Open bill</Link></p>}
      </form>
      {confirm && (
        <ConfirmDialog
          open={asking}
          onClose={() => setAsking(false)}
          title={confirm.title}
          body={confirm.body}
          confirmLabel={confirm.label ?? "Delete"}
          tone="danger"
          onConfirm={() => {
            confirmed.current = true;
            form.current?.requestSubmit();
          }}
        />
      )}
    </>
  );
}
