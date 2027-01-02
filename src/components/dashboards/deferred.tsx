"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { loadSection, type Section } from "./sections";

/** Keep native details and load a closed section only on its first expansion. */
export function DeferredSection({ section, range, summary, count, testId }: {
  section: Section; range?: number; summary: string; count?: string; testId: string;
}) {
  const [panel, setPanel] = useState<React.ReactNode>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function open() {
    if (busy || panel !== undefined) return;
    setBusy(true);
    try {
      setPanel(await loadSection(section, range));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details onToggle={e => { if (e.currentTarget.open) void open(); }} className="group border-b border-line last:border-b-0" data-testid={testId}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-1 py-2.5 text-sm [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 shrink-0 text-muted transition-transform group-open:rotate-90" aria-hidden />
        <span className="t-section">{summary}</span>
        {count && <span className="text-[13px] text-muted">· {count}</span>}
      </summary>
      <div className="space-y-4 pb-4 pt-1">{panel ?? (failed && !busy
        ? <button className="text-brand underline" onClick={open}>Try again</button>
        : <p role="status">Loading {summary}…</p>)}
        <noscript><a href={`?section=${section}&range=${range ?? 30}`}>View {summary}</a></noscript></div>
    </details>
  );
}
