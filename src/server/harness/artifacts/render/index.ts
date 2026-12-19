/**
 * The ONLY entry to the renderers. Each renderer is imported dynamically, on demand, so nothing here is traced into
 * (or evaluated by) code paths that never render (H-11). Renders are serialised (one at a time, a small bounded queue), bounded by
 * LIMITS.renderMs and the output cap, and cooperatively cancellable between blocks, rows and lines.
 */
import { parseDocSpec, type Audience } from "../docspec";
import { LIMITS, type ArtifactKind } from "../limits";

export class RenderFailed extends Error {
  constructor(readonly code: "too_large" | "timeout" | "unsupported" | "busy" | "cancelled", msg: string) {
    super(msg);
  }
}

export type Rendered = { kind: ArtifactKind; bytes: Buffer };
export type RenderOpts = {
  /** Code-owned provenance/confidentiality line, printed in EVERY format (H3-16). Required: callers cannot opt out. */
  marking: string;
  signal?: AbortSignal;
  /** Epoch ms after which the render must stop. */
  deadlineAt?: number;
};
export type CheckFn = () => void;

/** Test hook: counts renders that actually started. */
export const renderStats = { started: 0 };

let running = false;
const waiters: (() => void)[] = [];
async function acquire(check: CheckFn, signal?: AbortSignal): Promise<void> {
  if (!running) { running = true; return; }
  if (waiters.length >= LIMITS.maxQueuedRenders) throw new RenderFailed("busy", "too many renders are waiting");
  // A cancelled waiter leaves the queue at once instead of holding a slot until its turn.
  await new Promise<void>((res, rej) => {
    const w = () => { signal?.removeEventListener("abort", onAbort); res(); };
    const onAbort = () => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); rej(new RenderFailed("cancelled", "render cancelled while queued")); } };
    signal?.addEventListener("abort", onAbort, { once: true });
    waiters.push(w);
  });
  try { check(); } catch (e) { release(); throw e; }
}
function release() {
  const next = waiters.shift();
  if (next) next(); else running = false;
}

/** Size-checks and validates the spec FIRST, then renders. Throws DocSpecTooLarge before any renderer is loaded. */
export async function renderDocSpec(rawSpec: unknown, kind: ArtifactKind, audience: Audience, opts: RenderOpts): Promise<Rendered> {
  const spec = parseDocSpec(rawSpec);
  const check: CheckFn = () => {
    if (opts.signal?.aborted || (opts.deadlineAt !== undefined && Date.now() >= opts.deadlineAt)) throw new RenderFailed("cancelled", "render cancelled or past its deadline");
  };
  check();
  await acquire(check, opts.signal);
  let stopped = false;
  const guarded: CheckFn = () => { if (stopped) throw new RenderFailed("timeout", "render exceeded its time limit"); check(); };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    renderStats.started += 1;
    const work = (async (): Promise<Buffer> => {
      if (kind === "csv") return (await import("./csv")).renderCsv(spec, audience, opts.marking);
      if (kind === "html") return (await import("./html")).renderHtml(spec, audience, opts.marking);
      if (kind === "pdf") return (await import("./pdf")).renderPdf(spec, audience, opts.marking, guarded);
      throw new RenderFailed("unsupported", `unsupported artifact kind: ${String(kind)}`);
    })();
    const limit = new Promise<never>((_, rej) => {
      timer = setTimeout(() => { stopped = true; rej(new RenderFailed("timeout", "render exceeded its time limit")); }, LIMITS.renderMs);
    });
    const bytes = await Promise.race([work, limit]);
    if (bytes.length > LIMITS.artifactBytes) throw new RenderFailed("too_large", `rendered file is ${bytes.length} bytes (cap ${LIMITS.artifactBytes})`);
    return { kind, bytes };
  } finally {
    clearTimeout(timer);
    stopped = true;
    release();
  }
}
