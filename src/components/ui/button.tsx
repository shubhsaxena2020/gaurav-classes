"use client";

import * as React from "react";
import { useFormStatus } from "react-dom";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { buttonClass, type BtnSize, type BtnVariant } from "./button-class";

export type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: BtnVariant;
  size?: BtnSize;
  /** Shows a spinner, disables the button and sets aria-busy. A submit button also does this by itself while its form's action runs. */
  loading?: boolean;
};

/**
 * The one button. Inside a form whose action is a server action (or an ActionForm) a submit button reads the form's status
 * and goes busy on its own, so a double submit is impossible. Forms driven by useActionState pass `loading={pending}`.
 */
export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = "primary", size = "md", loading, className, children, disabled, type, ...props }, ref) {
  const { pending: formPending } = useFormStatus();
  const busy = loading ?? (type !== "button" && type !== "reset" && formPending);
  return (
    <button ref={ref} type={type} className={buttonClass(variant, size, className)} disabled={disabled || busy} aria-busy={busy || undefined} data-busy={busy || undefined} {...props}>
      {busy && <Loader2 className="spinner size-4 shrink-0" aria-hidden />}
      {children}
    </button>
  );
});

/** A submit button for server-action forms. Shows `pendingLabel` (when given) while the form's action runs. */
export function SubmitButton({ pendingLabel, children, ...props }: Omit<ButtonProps, "type"> & { pendingLabel?: React.ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" {...props}>
      {pending && pendingLabel ? pendingLabel : children}
    </Button>
  );
}

/** Icon-only button. `label` is required: it is the accessible name and the tooltip. */
export const IconButton = React.forwardRef<HTMLButtonElement, Omit<ButtonProps, "children" | "size"> & { label: string; children: React.ReactNode; badge?: number }>(function IconButton({ label, children, badge, variant = "ghost", className, loading, ...props }, ref) {
  return (
    <Button ref={ref} variant={variant} loading={loading} aria-label={label} title={label} className={cn("relative size-10 shrink-0 px-0", className)} {...props}>
      {!loading && children}
      {!!badge && <span className="absolute -right-0.5 -top-0.5 grid min-w-[18px] place-items-center rounded-full bg-brand px-1 text-[10px] font-extrabold leading-[18px] text-brand-fg">{badge > 99 ? "99+" : badge}</span>}
    </Button>
  );
});
