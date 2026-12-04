import * as React from "react";
import { TriangleAlert } from "lucide-react";
import Link from "@/components/ui/link";
import { cn } from "@/lib/utils";
import { buttonClass, type BtnSize, type BtnVariant } from "@/components/ui/button-class";

// Client pieces live in src/components/ui/*; this file stays a server-safe barrel for the common ones.
export { Button, IconButton, SubmitButton } from "@/components/ui/button";
export { FormMessage, useResultToast } from "@/components/ui/form-message";
export { ActionForm } from "@/components/ui/action-form";
export { buttonClass, type BtnVariant };

export function LinkButton({ variant = "primary", size = "md", className, ...props }: React.ComponentProps<typeof Link> & { variant?: BtnVariant; size?: BtnSize }) {
  return <Link prefetch={false} className={buttonClass(variant, size, className)} {...props} />;
}

const fieldCls =
  "w-full rounded-xl border border-line bg-surface px-3 text-sm text-foreground placeholder:text-muted/70 transition-[border-color,box-shadow] duration-150 focus:border-brand focus:outline-none focus:shadow-[var(--ring)] disabled:bg-background disabled:opacity-70 aria-[invalid=true]:border-bad aria-[invalid=true]:focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--bad)_25%,transparent)]";

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...p }, ref) {
  return <input ref={ref} className={cn(fieldCls, "h-10", className)} {...p} />;
});

export function Select({ className, ...p }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(fieldCls, "h-10 pr-8", className)} {...p} />;
}

export function Textarea({ className, ...p }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(fieldCls, "min-h-20 py-2", className)} {...p} />;
}

/** Label + control + hint/error. With an error the control gets a red border (via the has-selector) and the message is announced. */
export function Field({ label, error, hint, children, className }: { label: string; error?: string; hint?: string; children: React.ReactNode; className?: string }) {
  // The hint and error sit outside the <label> so they do not become part of the field's accessible name.
  return (
    <div className={cn("block", error && "[&_input]:border-bad [&_select]:border-bad [&_textarea]:border-bad", className)}>
      <label className="block">
        <span className="mb-1.5 block text-xs font-semibold text-foreground/80">{label}</span>
        {children}
      </label>
      {hint && !error && <span className="mt-1 block text-xs text-muted">{hint}</span>}
      {error && (
        <span className="mt-1 block text-xs font-medium text-bad" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

export function Card({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-2xl border border-line bg-surface shadow-card", className)} {...p} />;
}
/** A Card with a heading row and optional actions. */
export const Panel = ({ title, actions, children, className }: { title: string; actions?: React.ReactNode; children: React.ReactNode; className?: string }) => (
  <Card className={cn("p-5", className)}>
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-base font-bold">{title}</h2>
      {actions}
    </div>
    {children}
  </Card>
);

const badgeTones = {
  neutral: "bg-surface-2 text-muted ring-line",
  brand: "bg-brand-tint text-brand ring-brand/20",
  ok: "bg-ok-tint text-ok ring-ok/20",
  warn: "bg-warn-tint text-warn ring-warn/25",
  bad: "bg-bad-tint text-bad ring-bad/20",
};
/** The "bad" tone is a dark maroon, not the brand red, and always carries a warning icon so an error never reads as a brand accent. */
export function Badge({ tone = "neutral", className, children, ...p }: React.HTMLAttributes<HTMLSpanElement> & { tone?: keyof typeof badgeTones }) {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset", badgeTones[tone], className)} {...p}>
      {tone === "bad" && <TriangleAlert className="size-3 shrink-0" aria-hidden />}
      {children}
    </span>
  );
}
export const Pill = Badge;

/** Page title row. The title may wrap and the actions drop below it on a phone, so the two never overlap. */
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between lg:mb-4">
      <div className="min-w-0">
        <h1 className="break-words text-2xl font-bold tracking-tight text-foreground sm:text-[1.75rem] lg:text-2xl">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line bg-surface px-6 py-14 text-center">
      <svg aria-hidden width="44" height="44" viewBox="0 0 44 44" fill="none" className="mb-3 text-brand/70">
        <rect x="8" y="6" width="28" height="32" rx="4" stroke="currentColor" strokeWidth="2" />
        <path d="M15 16h14M15 23h14M15 30h8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <path d="M30 31l3 3 5-6" stroke="var(--accent)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <p className="text-sm font-bold text-foreground">{title}</p>
      {body && <p className="mt-1 max-w-sm text-sm text-muted">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
