"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, CircleDashed, Hand, Loader2, OctagonX, Play, ShieldAlert, TriangleAlert, X } from "lucide-react";
import { Badge, Button, Card } from "@/components/ui";
import { cn } from "@/lib/utils";
import { statusBadge, type ConfirmView, type RunView as RunViewModel, type StepView } from "./reducer";
import type { ConfirmReply, RunStatusInfo } from "./use-run-poller";
import { isFinal } from "./use-run-poller";

const STEP_ICON: Record<StepView["state"], { icon: React.ReactNode; label: string }> = {
  pending: { icon: <CircleDashed className="size-5 text-muted" aria-hidden />, label: "Waiting" },
  running: { icon: <Loader2 className="spinner size-5 text-brand" aria-hidden />, label: "In progress" },
  done: { icon: <Check className="size-5 text-ok" aria-hidden />, label: "Done" },
  error: { icon: <TriangleAlert className="size-5 text-bad" aria-hidden />, label: "Problem" },
  waiting: { icon: <Hand className="size-5 text-warn" aria-hidden />, label: "Needs you" },
  stopped: { icon: <OctagonX className="size-5 text-bad" aria-hidden />, label: "Stopped" },
};

/** Step timeline. Every state has a text label as well as an icon, so colour is never the only signal. */
function Timeline({ steps }: { steps: StepView[] }) {
  if (!steps.length) return <p className="text-sm text-muted">Getting the plan ready.</p>;
  return (
    <ol className="space-y-1" aria-label="Steps">
      {steps.map((s) => {
        const meta = STEP_ICON[s.state];
        return (
          <li key={s.id} className="flex gap-3 rounded-lg px-1 py-2" aria-current={s.state === "running" ? "step" : undefined} data-testid="harness-step" data-step={s.id} data-state={s.state}>
            <span className="mt-0.5 shrink-0">{meta.icon}</span>
            <div className="min-w-0 flex-1">
              <p className={cn("break-words text-sm font-semibold", s.state === "pending" && "text-muted")}>{s.title}</p>
              <p className="text-xs text-muted">
                {meta.label}
                {s.ms !== undefined && s.state === "done" ? `, ${s.ms < 1000 ? `${s.ms} ms` : `${(s.ms / 1000).toFixed(1)} s`}` : ""}
                {s.message && s.state === "running" ? `. ${s.message}` : ""}
              </p>
              {s.state === "running" && s.pct !== undefined && (
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-label={`${s.title} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(s.pct)}>
                  <div className="h-full rounded-full bg-brand transition-[width] duration-300" style={{ width: `${Math.max(4, Math.min(100, s.pct))}%` }} />
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** "Label: value" lines become a definition list; anything else stays a plain line. React escapes every string, so nothing here can inject markup. */
function Lines({ lines, className }: { lines: string[]; className?: string }) {
  const pairs = lines.map((l) => {
    const i = l.indexOf(": ");
    return i > 0 && i < 40 ? ([l.slice(0, i), l.slice(i + 2)] as const) : ([null, l] as const);
  });
  return (
    <dl className={cn("grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]", className)}>
      {pairs.map(([k, v], i) =>
        k ? (
          <div key={i} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="min-w-0 break-words font-medium">{v}</dd>
          </div>
        ) : (
          <dd key={i} className="min-w-0 break-words sm:col-span-2">
            {v}
          </dd>
        ),
      )}
    </dl>
  );
}

const clock = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
};

/**
 * The Confirm card for a `needs_confirm` outcome. It shows exactly the typed change list carried by the approval itself, and Confirm
 * asks the server to accept THIS approval once, before its expiry, after re-checking your permission. There is no "I trust this
 * content" tick box: a run that read untrusted material never gets to write, so there is nothing to override here. Without a change
 * list, with the emergency stop on, after expiry, or while the view is out of sync, Confirm is not offered.
 */
function ConfirmCard({ confirm, gateOn, simulated, onConfirm, onCancel }: { confirm: ConfirmView; gateOn: boolean; simulated: boolean; onConfirm: () => Promise<ConfirmReply>; onCancel: () => Promise<boolean> }) {
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const ref = useRef<HTMLDivElement>(null);
  const expiresMs = Date.parse(confirm.expiresAt);
  const expired = Number.isFinite(expiresMs) && now >= expiresMs;
  useEffect(() => {
    if (expired || !Number.isFinite(expiresMs)) return;
    const t = setTimeout(() => setNow(Date.now()), Math.min(2_147_000_000, expiresMs - Date.now() + 250));
    return () => clearTimeout(t);
  }, [expired, expiresMs]);
  useEffect(() => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    ref.current?.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
  }, []);
  const noChanges = confirm.changes.length === 0;
  const blocked = gateOn || expired || noChanges;
  return (
    <Card className="scroll-mb-28 overflow-hidden border-brand" data-testid="harness-confirm" role="group" aria-labelledby="confirm-title">
      <div ref={ref} className="flex flex-wrap items-center gap-2 border-b border-line bg-brand-tint px-4 py-2.5">
        <Badge tone="warn">{expired ? "Expired" : "Needs your OK"}</Badge>
        {simulated && <Badge tone="neutral">Simulation</Badge>}
        <h3 id="confirm-title" className="min-w-0 break-words text-sm font-bold">
          {confirm.title}
        </h3>
      </div>
      <div className="space-y-3 px-4 py-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">This will change</p>
        {noChanges ? (
          <p className="rounded-lg bg-warn-tint px-3 py-2 text-sm font-medium text-warn">This request did not say what it will change, so it cannot be approved. Cancel the run.</p>
        ) : (
          <Lines lines={confirm.changes.map((c) => `${c.label}: ${c.value}`)} />
        )}
        <p className="text-xs text-muted">
          {expired ? "This approval ran out of time. Nothing was changed." : `Confirming checks that you are still allowed to do this, right now. Valid until ${clock(confirm.expiresAt)}. Nothing is saved until you confirm.`}
        </p>
        {gateOn && <p className="rounded-lg bg-bad-tint px-3 py-2 text-sm font-medium text-bad">The emergency stop is on. Nothing can be confirmed.</p>}
        {error && (
          <p role="alert" className="rounded-lg bg-bad-tint px-3 py-2 text-sm font-medium text-bad">
            {error}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
        <Button
          type="button"
          size="md"
          loading={busy || accepted}
          disabled={blocked}
          onClick={async () => {
            if (busy || accepted || blocked) return;
            setBusy(true);
            setError(null);
            const r = await onConfirm();
            if (r.ok) setAccepted(true); // stays locked until the poll clears the card: a second click would be a second approval
            else setError(r.error);
            setBusy(false);
          }}
          data-testid="harness-confirm-yes"
        >
          <Check className="size-4" aria-hidden /> Confirm
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={busy || accepted}
          onClick={async () => {
            setBusy(true);
            if (!(await onCancel())) setError("Could not cancel. It may already have finished.");
            setBusy(false);
          }}
          data-testid="harness-confirm-cancel"
        >
          <X className="size-4" aria-hidden /> Cancel run
        </Button>
      </div>
    </Card>
  );
}

export function RunView({ view, info, title, gateOn, simulated, onBack, onConfirm, onCancel, onResume, onRebuild }: { view: RunViewModel; info: RunStatusInfo | undefined; title: string; gateOn: boolean; simulated: boolean; onBack: () => void; onConfirm: (pendingId: string) => Promise<ConfirmReply>; onCancel: () => Promise<boolean>; onResume: () => void; onRebuild: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const hadConfirm = useRef(false);
  const status = info?.status ?? (view.terminal ? (view.terminal.kind === "completed" ? "completed" : view.terminal.kind) : "queued");
  const badge = statusBadge(status, info?.stopReason);
  const final = isFinal(status);
  const killed = status === "killed" && (info?.stopReason === "kill_switch" || gateOn);
  const live = view.steps.find((s) => s.state === "running") ?? view.steps.find((s) => s.state === "waiting");
  const announce = view.terminal ? view.terminal.text : view.confirm ? "This run needs your confirmation." : live ? `${live.title}. ${STEP_ICON[live.state].label}.` : "";
  const offerConfirm = !!view.confirm && !final && !view.broken;

  // Focus: opening a run moves focus to its heading (a screen-reader and keyboard anchor); when the card that held focus goes
  // away (confirmed, cancelled, run ended) focus returns to the heading instead of falling to the page top.
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (hadConfirm.current && !offerConfirm) {
      const el = document.activeElement;
      if (!el || el === document.body || !document.contains(el)) headingRef.current?.focus({ preventScroll: true });
    }
    hadConfirm.current = offerConfirm;
  }, [offerConfirm]);

  return (
    <section aria-labelledby="run-title" className="min-w-0 space-y-3" data-testid="harness-run" data-run={view.runId} data-status={status}>
      <div className="flex flex-wrap items-start gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onBack} className="lg:hidden" data-testid="harness-back">
          <ArrowLeft className="size-4" aria-hidden /> All skills
        </Button>
        <div className="min-w-0 flex-1">
          <h2 id="run-title" ref={headingRef} tabIndex={-1} className="break-words text-base font-bold outline-none focus-visible:underline">
            {title}
          </h2>
          <p className="text-xs text-muted">Run {view.runId.slice(4, 12)}</p>
        </div>
        <Badge tone={badge.tone} data-testid="harness-status">
          {badge.label}
        </Badge>
        {status === "paused" && (
          <Button type="button" size="sm" variant="secondary" onClick={onResume} disabled={gateOn} data-testid="harness-resume">
            <Play className="size-4" aria-hidden /> Resume
          </Button>
        )}
        {!final && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setErr((await onCancel()) ? null : "Could not cancel. It may already have finished.");
              setBusy(false);
            }}
            data-testid="harness-cancel"
          >
            <X className="size-4" aria-hidden /> Cancel
          </Button>
        )}
      </div>

      {/* Announces step changes and the final result to screen readers without moving focus. */}
      <div role="status" aria-live="polite" className="sr-only" data-testid="harness-live">
        {announce}
      </div>

      {simulated && (
        <p className="rounded-xl border border-line bg-surface-2 px-3 py-2 text-xs font-medium text-muted" data-testid="harness-simulated">
          Simulation: this run uses made-up demo figures. Nothing here reads or changes your centre&apos;s real data.
        </p>
      )}
      {killed && (
        <p role="alert" className="flex items-start gap-2 rounded-xl border border-bad/30 bg-bad-tint px-3 py-2 text-sm font-medium text-bad">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> This run was stopped by the emergency stop. Nothing more was done.
        </p>
      )}
      {view.broken && !final && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-xl border border-warn/30 bg-warn-tint px-3 py-2 text-sm font-medium text-warn" data-testid="harness-broken">
          This run view is out of sync, so approvals are paused here.
          <Button type="button" size="sm" variant="secondary" onClick={onRebuild}>
            Reload this run
          </Button>
        </div>
      )}
      {err && !view.confirm && (
        <p role="alert" className="rounded-xl bg-bad-tint px-3 py-2 text-sm font-medium text-bad">
          {err}
        </p>
      )}

      <Card className="p-4">
        <Timeline steps={view.steps} />
      </Card>

      {offerConfirm && <ConfirmCard key={view.confirm!.pendingId} confirm={view.confirm!} gateOn={gateOn} simulated={simulated} onConfirm={() => onConfirm(view.confirm!.pendingId)} onCancel={onCancel} />}

      {view.input && !final && (
        <Card className="p-4" data-testid="harness-input">
          <p className="text-sm font-semibold">{view.input.question}</p>
          <p className="mt-1 text-xs text-muted">This skill asked a question the workspace cannot answer yet. Cancel the run and start it again with different choices.</p>
        </Card>
      )}

      {view.messages.length > 0 && (
        <Card className="p-4" data-testid="harness-notes">
          <h3 className="mb-2 text-sm font-bold">What it found</h3>
          <div className="space-y-2">
            {view.messages.map((m) => (
              <Lines key={m.seq} lines={m.text.split("\n")} />
            ))}
          </div>
        </Card>
      )}

      {view.terminal && (
        <Card className={cn("p-4", view.terminal.kind === "completed" ? "border-ok/40" : view.terminal.kind === "failed" ? "border-bad/40" : "")} data-testid="harness-result" data-kind={view.terminal.kind}>
          <div className="flex items-center gap-2">
            <Badge tone={view.terminal.kind === "completed" ? "ok" : view.terminal.kind === "failed" ? "bad" : "neutral"}>{view.terminal.kind === "completed" ? "Result" : view.terminal.kind === "failed" ? "Did not finish" : "Cancelled"}</Badge>
          </div>
          <p className="mt-2 break-words text-sm">{view.terminal.kind === "completed" ? (/^(\d+) steps$/.exec(view.terminal.text) ? `All ${/^(\d+) steps$/.exec(view.terminal.text)![1]} steps finished.` : view.terminal.text) : view.terminal.text}</p>
        </Card>
      )}
    </section>
  );
}
