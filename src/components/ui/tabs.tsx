"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

/** Accessible tabs: arrow keys move between tabs, Home/End jump, only the active panel is rendered. */
export function Tabs({ tabs, defaultId, label }: { tabs: { id: string; label: string; content: React.ReactNode; count?: number }[]; defaultId?: string; label: string }) {
  const [active, setActive] = React.useState(defaultId ?? tabs[0]?.id);
  const base = React.useId();
  const refs = React.useRef<Record<string, HTMLButtonElement | null>>({});
  function onKey(e: React.KeyboardEvent) {
    const i = tabs.findIndex((t) => t.id === active);
    const next = e.key === "ArrowRight" ? (i + 1) % tabs.length : e.key === "ArrowLeft" ? (i - 1 + tabs.length) % tabs.length : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    setActive(tabs[next].id);
    refs.current[tabs[next].id]?.focus();
  }
  return (
    <div>
      <div role="tablist" aria-label={label} onKeyDown={onKey} className="flex gap-1 overflow-x-auto border-b border-line">
        {tabs.map((t) => (
          <button
            key={t.id}
            ref={(el) => void (refs.current[t.id] = el)}
            role="tab"
            id={`${base}-${t.id}`}
            aria-selected={active === t.id}
            aria-controls={`${base}-p-${t.id}`}
            tabIndex={active === t.id ? 0 : -1}
            onClick={() => setActive(t.id)}
            type="button"
            className={cn("-mb-px whitespace-nowrap border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors", active === t.id ? "border-brand text-brand" : "border-transparent text-muted hover:text-foreground")}
          >
            {t.label}
            {t.count != null && <span className="ml-2 rounded-full bg-brand-tint px-2 py-0.5 text-xs text-brand">{t.count}</span>}
          </button>
        ))}
      </div>
      {tabs.map((t) => (
        <div key={t.id} role="tabpanel" id={`${base}-p-${t.id}`} aria-labelledby={`${base}-${t.id}`} hidden={active !== t.id} className="pt-4">
          {active === t.id && t.content}
        </div>
      ))}
    </div>
  );
}
