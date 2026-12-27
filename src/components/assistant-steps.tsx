"use client";

import { useState } from "react";
import { Check, ChevronRight, LoaderCircle, TriangleAlert } from "lucide-react";
import type { AgentStep } from "@/server/ai/agent/events";

export function WorkSteps({ steps, seconds, pending }: { steps: AgentStep[]; seconds?: number; pending: boolean }) {
  const [expanded, setExpanded] = useState(false);
  if (!pending && !steps.length) return null;
  return <div className="text-sm text-muted">
    <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)} className="flex min-h-10 items-center gap-1 text-left font-semibold hover:text-foreground">
      {pending ? <span className="flex items-center gap-2" role="status" data-testid="assistant-thinking">
        <LoaderCircle className="size-4 animate-spin text-brand" aria-hidden />
        {steps.findLast(s => s.status === "running")?.label ?? "Reading your request"}…
      </span> : <>Worked for {seconds} s · {steps.length} {steps.length === 1 ? "step" : "steps"}</>}
      <ChevronRight className={expanded ? "size-4 rotate-90" : "size-4"} aria-hidden />
    </button>
    {expanded && <ol className="ml-2 mt-1 space-y-2 border-l border-line py-1 pl-4" aria-live="polite">
      {steps.map(step => <li key={step.id} className="flex items-start gap-2">
        {step.status === "running" && pending ? <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin text-brand" aria-label="Working" />
          : step.status === "done" ? <Check className="mt-0.5 size-4 shrink-0 text-ok" aria-label="Done" />
          : <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-label="Incomplete" />}
        <div>{step.agent && !step.label.includes(step.agent) && <strong>{step.agent} · </strong>}{step.label}
          {step.detail && <p className="text-xs">{step.detail}</p>}
        </div>
      </li>)}
    </ol>}
  </div>;
}
