import { cn } from "@/lib/utils";

const TINTS = ["bg-brand-tint text-brand", "bg-warn-tint text-warn", "bg-ok-tint text-ok", "bg-bad-tint text-bad"];

/** Initials in a coloured circle; the colour is stable for a given name. */
export function Avatar({ name, size = 36, className }: { name: string; size?: number; className?: string }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join("").toUpperCase() || "?";
  const tint = TINTS[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % TINTS.length];
  return (
    <span aria-hidden className={cn("inline-grid shrink-0 place-items-center rounded-full font-bold", tint, className)} style={{ width: size, height: size, fontSize: Math.max(12, size * 0.36) }}>
      {initials}
    </span>
  );
}
