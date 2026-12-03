import { cn } from "@/lib/utils";

const base =
  "press inline-flex items-center justify-center gap-1.5 rounded-xl text-sm font-semibold whitespace-nowrap select-none disabled:pointer-events-none disabled:opacity-50 aria-busy:cursor-progress aria-busy:opacity-90";
const variants = {
  primary: "bg-brand text-brand-fg hover:bg-brand-hover shadow-sm",
  accent: "bg-accent text-ink hover:brightness-95 shadow-sm",
  secondary: "bg-surface text-foreground border border-line hover:bg-brand-tint hover:border-brand/30",
  ghost: "text-muted hover:bg-brand-tint hover:text-brand",
  danger: "bg-bad text-brand-fg hover:brightness-95 shadow-sm",
};
const sizes = { sm: "h-8 px-3 text-xs", md: "h-10 px-4", lg: "h-11 px-5 text-base" };

export type BtnVariant = keyof typeof variants;
export type BtnSize = keyof typeof sizes;

/** Class string for anything that should look like a button (links included). Server-safe. */
export function buttonClass(variant: BtnVariant = "primary", size: BtnSize = "md", className?: string) {
  return cn(base, variants[variant], sizes[size], className);
}
