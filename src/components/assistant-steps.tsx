"use client";

import { useEffect, useState } from "react";
import { Check, ChevronRight, LoaderCircle, TriangleAlert } from "lucide-react";
import type { AgentStep } from "@/server/ai/agent/events";

export function WorkSteps({ steps, seconds, pending }: { steps: AgentStep[]; seconds?: number; pending: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!pending) return;
    const start = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [pending]);
  if (!pending && !steps.length) return null;
  return <div className="text-sm text-muted">
    <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)} disabled={!steps.length} className="flex min-h-11 items-center gap-1 text-left font-semibold hover:text-foreground">
      {pending ? <span className="flex items-center gap-2" data-testid="assistant-thinking">
        <LoaderCircle className="size-4 animate-spin text-brand" aria-hidden />
        {steps.findLast(s => s.status === "running")?.label ?? (steps.length ? "Preparing your answer" : "Reading your request")}…
        <span aria-hidden className="tabular-nums text-xs">{elapsed > 0 && elapsed + " s"}</span>
      </span> : <>{seconds === undefined ? "Activity" : "Worked for " + seconds + " s"} · {steps.length} {steps.length === 1 ? "step" : "steps"}</>}
      {!!steps.length && <ChevronRight className={expanded ? "size-4 rotate-90" : "size-4"} aria-hidden />}
    </button>
    {expanded && <ol className="ml-2 mt-1 space-y-2 border-l border-line py-1 pl-4">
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
