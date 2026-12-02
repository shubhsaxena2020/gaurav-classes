import * as React from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";

const btnBase =
  "inline-flex items-center justify-center gap-1.5 rounded-lg text-sm font-semibold transition-colors disabled:pointer-events-none disabled:opacity-50 whitespace-nowrap";
const btnVariants = {
  primary: "bg-brand text-brand-fg hover:bg-brand-hover shadow-sm",
  secondary: "bg-surface text-foreground border border-line hover:bg-background",
  ghost: "text-muted hover:bg-brand-tint hover:text-brand",
  danger: "bg-bad text-white hover:brightness-95",
};
const btnSizes = { sm: "h-8 px-3 text-xs", md: "h-10 px-4", lg: "h-11 px-5 text-base" };
export type BtnVariant = keyof typeof btnVariants;

export function buttonClass(variant: BtnVariant = "primary", size: keyof typeof btnSizes = "md", className?: string) {
  return cn(btnBase, btnVariants[variant], btnSizes[size], className);
}

export function Button({ variant = "primary", size = "md", className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: keyof typeof btnSizes }) {
  return <button className={buttonClass(variant, size, className)} {...props} />;
}

export function LinkButton({ variant = "primary", size = "md", className, ...props }: React.ComponentProps<typeof Link> & { variant?: BtnVariant; size?: keyof typeof btnSizes }) {
  return <Link prefetch={false} className={buttonClass(variant, size, className)} {...props} />;
}

const fieldCls =
  "w-full rounded-lg border border-line bg-surface px-3 text-sm text-foreground placeholder:text-muted/70 focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/10 disabled:bg-background";

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...p }, ref) {
  return <input ref={ref} className={cn(fieldCls, "h-10", className)} {...p} />;
});

export function Select({ className, ...p }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(fieldCls, "h-10 pr-8", className)} {...p} />;
}

export function Field({ label, error, hint, children, className }: { label: string; error?: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={cn("block", className)}>
      <span className="mb-1.5 block text-xs font-semibold text-foreground/80">{label}</span>
      {children}
      {hint && !error && <span className="mt-1 block text-xs text-muted">{hint}</span>}
      {error && (
        <span className="mt-1 block text-xs text-bad" role="alert">
          {error}
        </span>
      )}
    </label>
  );
}

export function Card({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-2xl border border-line bg-surface shadow-card", className)} {...p} />;
}

const badgeTones = {
  neutral: "bg-background text-muted ring-line",
  brand: "bg-brand-tint text-brand ring-brand/20",
  ok: "bg-ok-tint text-ok ring-ok/20",
  warn: "bg-warn-tint text-warn ring-warn/25",
  bad: "bg-bad-tint text-bad ring-bad/20",
};
export function Badge({ tone = "neutral", className, ...p }: React.HTMLAttributes<HTMLSpanElement> & { tone?: keyof typeof badgeTones }) {
  return <span className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset", badgeTones[tone], className)} {...p} />;
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-foreground">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line bg-surface px-6 py-14 text-center">
      <p className="text-sm font-semibold text-foreground">{title}</p>
      {body && <p className="mt-1 max-w-sm text-sm text-muted">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function FormMessage({ state }: { state: { error?: string; message?: string; ok?: boolean } }) {
  if (state.error)
    return (
      <p role="alert" className="rounded-lg bg-bad-tint px-3 py-2 text-sm font-medium text-bad">
        {state.error}
      </p>
    );
  if (state.ok && state.message) return <p className="rounded-lg bg-ok-tint px-3 py-2 text-sm font-medium text-ok">{state.message}</p>;
  return null;
}
