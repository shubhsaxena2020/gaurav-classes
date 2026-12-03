"use client";

import * as React from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button, IconButton } from "./button";

/**
 * Modal built on the native <dialog>: the browser traps focus inside, closes on Escape, makes the page behind inert and
 * returns focus to the opener. We add the spring-in motion and a click-on-backdrop close.
 * `side` turns it into a Drawer/Sheet (left, right, or bottom on phones).
 */
type Side = "center" | "left" | "right" | "bottom";

export function Dialog({ open, onClose, title, description, side = "center", children, className, hideTitle }: { open: boolean; onClose: () => void; title: string; description?: string; side?: Side; children: React.ReactNode; className?: string; hideTitle?: boolean }) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  React.useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      d.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);
  const pos = {
    center: "m-auto w-[min(32rem,calc(100vw-1.5rem))] rounded-2xl [animation:gc-pop_220ms_var(--ease-spring)]",
    left: "mr-auto ml-0 mt-0 mb-0 h-dvh max-h-none w-[min(20rem,88vw)] rounded-r-2xl [animation:gc-slide-in_260ms_var(--ease-out)]",
    right: "ml-auto mr-0 mt-0 mb-0 h-dvh max-h-none w-[min(26rem,92vw)] rounded-l-2xl [animation:gc-slide-in-right_260ms_var(--ease-out)]",
    bottom: "mt-auto mb-0 mx-auto w-full max-w-lg max-h-[88dvh] rounded-t-2xl [animation:gc-sheet-up_280ms_var(--ease-out)]",
  }[side];
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className={cn("shadow-pop border border-line bg-surface p-0 text-foreground backdrop:bg-ink/55 backdrop:backdrop-blur-[2px]", pos, className)}
    >
      {open && (
        <div className="flex max-h-[inherit] min-h-0 flex-col">
          <div className="flex items-start gap-3 px-5 pb-2 pt-4">
            <div className="min-w-0 flex-1">
              <h2 id={titleId} className={cn("text-lg font-bold", hideTitle && "sr-only")}>
                {title}
              </h2>
              {description && <p className="mt-1 text-sm text-muted">{description}</p>}
            </div>
            <IconButton label="Close" onClick={onClose} className="-mr-2 -mt-1">
              <X className="size-5" aria-hidden />
            </IconButton>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">{children}</div>
        </div>
      )}
    </dialog>
  );
}

export const Drawer = Dialog;

/** Yes/no confirmation. `onConfirm` may be async: the button shows a spinner until it settles. */
export function ConfirmDialog({ open, onClose, title, body, confirmLabel = "Confirm", tone = "primary", onConfirm }: { open: boolean; onClose: () => void; title: string; body?: string; confirmLabel?: string; tone?: "primary" | "danger"; onConfirm: () => void | Promise<void> }) {
  const [busy, setBusy] = React.useState(false);
  return (
    <Dialog open={open} onClose={onClose} title={title} description={body}>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose} type="button">
          Cancel
        </Button>
        <Button
          type="button"
          variant={tone === "danger" ? "danger" : "primary"}
          loading={busy}
          onClick={async () => {
            if (busy) return;
            setBusy(true);
            try {
              await onConfirm();
            } finally {
              setBusy(false);
              onClose();
            }
          }}
        >
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
