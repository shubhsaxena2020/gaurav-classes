/**
 * Event-to-view reducer for the workspace run view (WP-09). Pure: no React, no I/O.
 * It consumes ONLY `HarnessEventSchema` envelopes (contract v0) as returned by the WP-02 poll endpoint; there is no second card or
 * event protocol. Events are applied strictly in `seq` order: a duplicate (seq <= lastSeq) is dropped, a gap (seq > lastSeq + 1) is
 * not applied and flags `gap` so the poller re-asks from `lastSeq`, and an envelope that fails the schema is counted and skipped.
 */
import { HarnessEventSchema, type HarnessEvent } from "@/server/harness/core/contract";

export type StepState = "pending" | "running" | "done" | "error" | "waiting" | "stopped";
export type StepView = { id: string; title: string; state: StepState; message?: string; pct?: number; tool?: string; ms?: number };
/** `preview` holds the lines of the `message` event(s) the step sent just before `confirm.required`: exactly what will change. */
export type ConfirmView = { pendingId: string; title: string; expiresAt: string; preview: string[]; stepId: string | null };
export type ArtifactView = { artifactId: string; name: string; kind: string; bytes: number; tainted: boolean };
export type TerminalKind = "completed" | "failed" | "cancelled";
export type RunView = {
  runId: string;
  purpose: string | null;
  mode: string | null;
  lastSeq: number;
  startedAt: string | null;
  steps: StepView[];
  messages: { seq: number; text: string; at: string }[];
  confirm: ConfirmView | null;
  input: { question: string; options: string[] } | null;
  artifacts: ArtifactView[];
  terminal: { kind: TerminalKind; text: string; code?: string } | null;
  /** seq of the latest step.started: messages after it are that step's preview lines. */
  stepSeq: number;
  /** True after an out-of-order event: the poller must re-ask from `lastSeq`. */
  gap: boolean;
  /** Envelopes that failed the schema (kept for diagnosis; never shown as content). */
  ignored: number;
};

export const emptyRun = (runId: string): RunView => ({ runId, purpose: null, mode: null, lastSeq: 0, startedAt: null, steps: [], messages: [], confirm: null, input: null, artifacts: [], terminal: null, stepSeq: 0, gap: false, ignored: 0 });

const setStep = (steps: StepView[], id: string, patch: Partial<StepView>, fallbackTitle?: string): StepView[] => {
  const i = steps.findIndex((s) => s.id === id);
  if (i < 0) return [...steps, { id, title: fallbackTitle ?? id, state: "pending", ...patch }];
  return steps.map((s, j) => (j === i ? { ...s, ...patch } : s));
};

const previewFrom = (messages: RunView["messages"], afterSeq: number): string[] =>
  messages
    .filter((m) => m.seq > afterSeq)
    .flatMap((m) => m.text.split("\n"))
    .map((l) => l.trim())
    .filter(Boolean);

function apply(v: RunView, e: HarnessEvent): RunView {
  const base: RunView = { ...v, lastSeq: e.seq, gap: false };
  switch (e.type) {
    case "run.started":
      return { ...base, purpose: e.data.purpose, mode: e.data.mode, startedAt: e.at };
    case "plan.created":
      // The plan lists every step up front, so the timeline shows what is coming before it starts.
      return { ...base, steps: e.data.steps.map((s) => ({ id: s.id, title: s.goal, state: "pending" as StepState })) };
    case "step.started":
      return { ...base, steps: setStep(base.steps, e.data.stepId, { state: "running", title: e.data.title, message: undefined, pct: undefined }, e.data.title), confirm: null, input: null, stepSeq: e.seq };
    case "step.progress":
      return { ...base, steps: setStep(base.steps, e.data.stepId, { message: e.data.message, pct: e.data.pct }) };
    case "tool.called":
      return { ...base, steps: setStep(base.steps, e.data.stepId, { tool: e.data.tool }) };
    case "tool.finished": {
      const st = e.data.status;
      const state: StepState = st === "ok" ? "done" : st === "needs_input" || st === "needs_confirm" ? "waiting" : st === "error" ? "error" : "stopped";
      return { ...base, steps: setStep(base.steps, e.data.stepId, { state, tool: e.data.tool, ms: e.data.ms }) };
    }
    case "input.required":
      return { ...base, input: { question: e.data.question, options: e.data.options } };
    case "confirm.required": {
      const stepId = base.steps.find((s) => s.state === "waiting")?.id ?? null;
      return { ...base, confirm: { pendingId: e.data.pendingId, title: e.data.title, expiresAt: e.data.expiresAt, preview: previewFrom(base.messages, base.stepSeq), stepId } };
    }
    case "artifact.created":
      return { ...base, artifacts: [...base.artifacts.filter((a) => a.artifactId !== e.data.artifact.artifactId), { ...e.data.artifact, tainted: e.data.tainted }] };
    case "message":
      return { ...base, messages: [...base.messages, { seq: e.seq, text: e.data.text, at: e.at }] };
    case "run.completed":
      return { ...base, confirm: null, input: null, terminal: { kind: "completed", text: e.data.summary } };
    case "run.failed":
      return { ...base, confirm: null, input: null, terminal: { kind: "failed", text: e.data.message, code: e.data.code } };
    case "run.cancelled":
      return { ...base, confirm: null, input: null, terminal: { kind: "cancelled", text: "Run cancelled. Nothing further was changed." } };
  }
}

/** Apply one envelope. Returns the SAME object when nothing changes (duplicate), so React skips the render. */
export function applyEvent(v: RunView, raw: unknown): RunView {
  const parsed = HarnessEventSchema.safeParse(raw);
  if (!parsed.success) {
    const seq = (raw as { seq?: unknown } | null)?.seq;
    // A malformed envelope still consumes its slot when it is the next one, otherwise the poller would re-fetch it forever.
    return { ...v, ignored: v.ignored + 1, lastSeq: typeof seq === "number" && seq === v.lastSeq + 1 ? seq : v.lastSeq };
  }
  const e = parsed.data;
  if (e.runId !== v.runId) return v;
  if (e.seq <= v.lastSeq) return v;
  if (e.seq > v.lastSeq + 1) return v.gap ? v : { ...v, gap: true };
  return apply(v, e);
}

/** Apply a batch in seq order (the poll returns them ordered, but the reducer does not rely on it). */
export function applyEvents(v: RunView, raws: unknown[]): RunView {
  const sorted = [...raws].sort((a, b) => ((a as { seq?: number })?.seq ?? 0) - ((b as { seq?: number })?.seq ?? 0));
  return sorted.reduce<RunView>((acc, r) => applyEvent(acc, r), v);
}

/** Envelope for one polled event (the poll omits the constant `v` and `runId`). */
export const toEnvelope = (runId: string, e: { seq: number; type: string; at: string; data: unknown }) => ({ v: 1 as const, runId, seq: e.seq, at: e.at, type: e.type, data: e.data });

export type RunBadge = { label: string; tone: "neutral" | "brand" | "ok" | "warn" | "bad" };
/** Plain-English status for the lists. Statuses come from the run row (poll/list), never from events. */
export function statusBadge(status: string, stopReason?: string | null): RunBadge {
  switch (status) {
    case "queued":
      return { label: "Starting", tone: "brand" };
    case "running":
      return { label: "Running", tone: "brand" };
    case "paused":
      return { label: "Paused", tone: "warn" };
    case "awaiting_input":
      return { label: "Needs you", tone: "warn" };
    case "completed":
      return { label: "Done", tone: "ok" };
    case "cancelled":
      return { label: "Cancelled", tone: "neutral" };
    case "killed":
      return { label: stopReason === "kill_switch" ? "Stopped (kill switch)" : "Stopped", tone: "bad" };
    case "denied":
      return { label: "Not allowed", tone: "bad" };
    case "budget_exceeded":
      return { label: "Over budget", tone: "bad" };
    case "deadline":
      return { label: "Timed out", tone: "bad" };
    case "hop_cap":
      return { label: "Stopped (too long)", tone: "bad" };
    default:
      return { label: "Failed", tone: "bad" };
  }
}
