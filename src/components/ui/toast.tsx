"use client";

import { useSyncExternalStore } from "react";
import { AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import { cn } from "@/lib/utils";

type Kind = "success" | "error" | "info";
export type ToastItem = { id: number; kind: Kind; message: string; undo?: { label: string; run: () => void | Promise<void> } };

// A tiny module-level store: any client code can call toast.success(...) without a provider.
let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const timers = new Map<number, ReturnType<typeof setTimeout>>();

function dismiss(id: number) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  items = items.filter((t) => t.id !== id);
  emit();
}

function push(kind: Kind, message: string, opts?: { undo?: ToastItem["undo"]; ms?: number }) {
  // The same message twice in a row replaces the first (a double tap must not stack up).
  const dup = items.find((t) => t.message === message && t.kind === kind);
  if (dup) dismiss(dup.id);
  const id = nextId++;
  items = [...items.slice(-3), { id, kind, message, undo: opts?.undo }];
  emit();
  timers.set(id, setTimeout(() => dismiss(id), opts?.ms ?? (kind === "error" ? 7000 : opts?.undo ? 8000 : 4000)));
  return id;
}

export const toast = {
  success: (message: string, opts?: { undo?: ToastItem["undo"] }) => push("success", message, opts),
  error: (message: string) => push("error", message),
  info: (message: string) => push("info", message),
  dismiss,
};

const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
const EMPTY: ToastItem[] = [];

const ICON = { success: CheckCircle2, error: AlertTriangle, info: Info };
const TONE = { success: "text-ok", error: "text-bad", info: "text-brand" };

/**
 * Mounted once in the root layout. The region is a polite live region (errors use role=alert), so screen readers
 * announce each toast. It sits above the phone tab bar and never covers page headings.
 */
export function Toaster() {
  const list = useSyncExternalStore(subscribe, () => items, () => EMPTY);
  return (
    <div className="no-print pointer-events-none fixed inset-x-0 bottom-20 z-[70] flex flex-col items-center gap-2 px-3 lg:bottom-6 lg:items-end lg:px-6" aria-live="polite" aria-atomic="false" data-testid="toaster">
      {list.map((t) => {
        const Icon = ICON[t.kind];
        return (
          <div key={t.id} role={t.kind === "error" ? "alert" : "status"} data-testid="toast" data-kind={t.kind} className="shadow-pop pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-sm font-medium text-foreground" style={{ animation: "gc-pop 220ms var(--ease-spring)" }}>
            <Icon className={cn("mt-0.5 size-5 shrink-0", TONE[t.kind])} aria-hidden />
            <p className="min-w-0 flex-1 break-words">{t.message}</p>
            {t.undo && (
              <button
                type="button"
                className="shrink-0 rounded-md px-2 py-0.5 text-sm font-bold text-brand hover:bg-brand-tint"
                onClick={async () => {
                  dismiss(t.id);
                  await t.undo!.run();
                }}
              >
                {t.undo.label}
              </button>
            )}
            <button type="button" aria-label="Dismiss" className="shrink-0 rounded-md p-0.5 text-muted hover:text-foreground" onClick={() => dismiss(t.id)}>
              <X className="size-4" aria-hidden />
            </button>
          </div>
        );
      })}
    </div>
  );
}
