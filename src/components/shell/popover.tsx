"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

/** A button that opens a floating panel: closes on Escape, outside click and when focus leaves; returns focus to the button. */
export function Popover({ trigger, children, panelClassName, align = "right", label }: { trigger: (p: { open: boolean; props: React.ButtonHTMLAttributes<HTMLButtonElement> & { ref: React.Ref<HTMLButtonElement> } }) => React.ReactNode; children: (close: () => void) => React.ReactNode; panelClassName?: string; align?: "left" | "right"; label: string }) {
  const [open, setOpen] = React.useState(false);
  const root = React.useRef<HTMLDivElement>(null);
  const btn = React.useRef<HTMLButtonElement>(null);
  const id = React.useId();
  const close = React.useCallback(() => setOpen(false), []);
  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btn.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={root} className="relative" onBlur={(e) => !root.current?.contains(e.relatedTarget as Node) && e.relatedTarget && setOpen(false)}>
      {trigger({ open, props: { ref: btn, type: "button", "aria-haspopup": "true", "aria-expanded": open, "aria-controls": id, onClick: () => setOpen((o) => !o) } })}
      {open && (
        <div id={id} role="region" aria-label={label} className={cn("shadow-pop absolute top-full z-50 mt-2 rounded-2xl border border-line bg-surface", align === "right" ? "right-0" : "left-0", panelClassName)} style={{ animation: "gc-pop 160ms var(--ease-out)" }}>
          {children(close)}
        </div>
      )}
    </div>
  );
}
