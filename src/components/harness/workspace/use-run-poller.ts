"use client";

/**
 * The workspace's one network loop (WP-02 contract, no SSE): a single POST /api/harness/runs/poll carries every followed run with its
 * last-seen seq. Rules:
 *  - ONE poll in flight at a time and ONE timer. A kick while a poll is outstanding is queued, not run in parallel, and only the
 *    response of the current request is applied (H9-12).
 *  - The next poll is never earlier than the server's `pollAfterMs`, the 2.6 s minimum gap, or the failure backoff deadline (3 s doubling to 30 s).
 *  - Every request has a 15 s deadline and is aborted when the page unmounts; nothing is started after unmount or while hidden (H9-13).
 *  - Only runs that can move (queued, running) and the run being viewed are polled. A paused run is resumed only by the user's
 *    Resume click; leaving the run view stops any automatic advance (H9-14).
 *  - A view that breaks (gap, undecodable event) is rebuilt from seq 0 at most twice, then shown as out of sync (H9-15).
 *  - 401/403 clears every cached run and stops everything (H9-25).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { applyEvents, emptyRun, toEnvelope, type RunView } from "./reducer";

export type RunStatusInfo = { status: string; stopReason: string | null; advanceable: boolean };
type PolledRun = { runId: string; status: string; stopReason: string | null; lastSeq: number; advanceable: boolean; needsResume: boolean; events: { seq: number; type: string; at: string; data: unknown }[] };
type PollReply = { ok: true; runs: PolledRun[]; pollAfterMs: number | null; throttled?: boolean } | { ok: false };
export type ConfirmReply = { ok: true } | { ok: false; error: string; /** The request may have reached the server: confirming again is safe (the server accepts an approval once). */ unknown?: boolean; expired?: boolean };

const MIN_GAP_MS = 2600; // the server refuses polls closer than 2.5 s
const MAX_BACKOFF_MS = 30_000;
const REQUEST_MS = 15_000;
const MAX_REBUILDS = 2;

export type Poller = {
  views: Record<string, RunView>;
  statuses: Record<string, RunStatusInfo>;
  online: boolean;
  signedOut: boolean;
  /** Ask for the next poll as soon as the rules allow (after launch, confirm, cancel, resume). */
  kick(): void;
  /** Follow a run from seq 0. */
  follow(runId: string, status?: RunStatusInfo): void;
  /** Learn about runs from a list snapshot WITHOUT changing the poll cadence; statuses already known from a poll win. */
  seed(list: ({ runId: string } & RunStatusInfo)[]): void;
  /** Advance one unit; with `resume` the run is resumed first (the user's Resume button). */
  drive(runId: string, opts?: { resume?: boolean }): Promise<void>;
  confirm(runId: string, pendingId: string): Promise<ConfirmReply>;
  cancel(runId: string): Promise<boolean>;
  /** Rebuild a run's view from seq 0. */
  rebuild(runId: string): void;
};

export const isFinal = (status: string): boolean => ["completed", "failed", "cancelled", "killed", "budget_exceeded", "deadline", "hop_cap", "denied"].includes(status);
const moving = (status: string): boolean => status === "queued" || status === "running";

/** `onSettled` runs when any followed run reaches a final state, so the lists and the gate banner can refresh. */
export function useRunPoller(opts: { openId: string | null; initial: Record<string, RunStatusInfo>; onSettled?: () => void }): Poller {
  const [views, setViews] = useState<Record<string, RunView>>({});
  const [statuses, setStatuses] = useState<Record<string, RunStatusInfo>>(opts.initial);
  const [online, setOnline] = useState(true);
  const [signedOut, setSignedOut] = useState(false);
  const viewsRef = useRef(views);
  const statusRef = useRef(statuses);
  const rebuilds = useRef(new Map<string, number>());
  const driving = useRef(new Set<string>());
  const timer = useRef<{ id: ReturnType<typeof setTimeout>; at: number } | null>(null);
  const inflight = useRef<AbortController | null>(null);
  const queued = useRef(false);
  const lastAt = useRef(0);
  const idle = useRef(0);
  const fails = useRef(0);
  const backoffUntil = useRef(0);
  const openRef = useRef(opts.openId);
  const settledRef = useRef(opts.onSettled);
  const life = useRef<AbortController | null>(null);
  const tickRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    openRef.current = opts.openId;
    settledRef.current = opts.onSettled;
  }, [opts.openId, opts.onSettled]);

  const alive = () => !!life.current && !life.current.signal.aborted;
  const post = useCallback((url: string, body?: unknown, ms = REQUEST_MS) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    life.current?.signal.addEventListener("abort", () => ctl.abort(), { once: true });
    const p = fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store", signal: ctl.signal });
    return { ctl, p: p.finally(() => clearTimeout(t)) };
  }, []);

  const schedule = useCallback((ms: number) => {
    if (!alive()) return;
    const at = Math.max(Date.now() + ms, backoffUntil.current, lastAt.current + MIN_GAP_MS);
    if (timer.current && timer.current.at <= at) return; // an earlier allowed timer already exists
    if (timer.current) clearTimeout(timer.current.id);
    timer.current = { at, id: setTimeout(() => ((timer.current = null), void tickRef.current()), Math.max(0, at - Date.now())) };
  }, []);
  const kick = useCallback(() => {
    idle.current = 0;
    if (inflight.current) queued.current = true;
    else schedule(0);
  }, [schedule]);

  const setView = useCallback((id: string, fn: (v: RunView) => RunView) => {
    const cur = viewsRef.current[id] ?? emptyRun(id);
    const next = fn(cur);
    if (next === cur && viewsRef.current[id]) return;
    viewsRef.current = { ...viewsRef.current, [id]: next };
    setViews(viewsRef.current);
  }, []);
  const setStatus = useCallback((id: string, s: RunStatusInfo) => {
    const cur = statusRef.current[id];
    if (cur && cur.status === s.status && cur.stopReason === s.stopReason && cur.advanceable === s.advanceable) return;
    statusRef.current = { ...statusRef.current, [id]: s };
    setStatuses(statusRef.current);
  }, []);
  const wipe = useCallback(() => {
    viewsRef.current = {};
    statusRef.current = {};
    setViews({});
    setStatuses({});
    setSignedOut(true);
    life.current?.abort();
    if (timer.current) clearTimeout(timer.current.id);
    timer.current = null;
  }, []);

  const drive = useCallback(
    async (runId: string, o?: { resume?: boolean }) => {
      if (!alive() || driving.current.has(runId)) return;
      driving.current.add(runId);
      try {
        if (o?.resume) {
          const r = await post(`/api/harness/runs/${runId}/resume`).p;
          if (!r.ok || !alive()) return;
        }
        // Past an await: do not start a unit if the user left the run (automatic advance only) or the page is gone.
        if (!alive() || (!o?.resume && openRef.current !== runId)) return;
        await post(`/api/harness/runs/${runId}/advance`, undefined, 280_000).p;
      } catch {
        // The next poll shows the truth; a dropped request just means no progress yet.
      } finally {
        driving.current.delete(runId);
        if (alive()) kick();
      }
    },
    [kick, post],
  );

  const tick = useCallback(async () => {
    if (!alive() || inflight.current) return;
    if (typeof document !== "undefined" && document.hidden) return; // resumed by visibilitychange
    const ids = new Set<string>();
    for (const [id, s] of Object.entries(statusRef.current)) if (moving(s.status)) ids.add(id);
    const open = openRef.current;
    if (open && !viewsRef.current[open]?.terminal && !viewsRef.current[open]?.broken) ids.add(open);
    const cursors = [...ids].slice(0, 8).map((runId) => ({ runId, afterSeq: viewsRef.current[runId]?.lastSeq ?? 0 }));
    if (!cursors.length) return;
    lastAt.current = Date.now();
    const req = post("/api/harness/runs/poll", { cursors, idleStreak: idle.current });
    inflight.current = req.ctl;
    try {
      const res = await req.p;
      if (inflight.current !== req.ctl || !alive()) return; // stale or unmounted: apply nothing
      if (res.status === 401 || res.status === 403) {
        wipe();
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as PollReply;
      if (inflight.current !== req.ctl || !alive()) return;
      if (!body.ok) throw new Error("denied");
      fails.current = 0;
      backoffUntil.current = 0;
      setOnline(true);
      let progressed = false;
      let settled = false;
      for (const r of body.runs) {
        const before = viewsRef.current[r.runId]?.lastSeq ?? 0;
        if (r.events.length) setView(r.runId, (v) => applyEvents(v, r.events.map((e) => toEnvelope(r.runId, e))));
        else if (!viewsRef.current[r.runId]) setView(r.runId, (v) => v);
        const v = viewsRef.current[r.runId];
        if (v && v.lastSeq > before) progressed = true;
        if (v?.broken) {
          const n = rebuilds.current.get(r.runId) ?? 0;
          if (n < MAX_REBUILDS) {
            rebuilds.current.set(r.runId, n + 1);
            viewsRef.current = { ...viewsRef.current, [r.runId]: emptyRun(r.runId) };
            setViews(viewsRef.current);
            progressed = true;
          }
        }
        const prev = statusRef.current[r.runId]?.status;
        if (prev && !isFinal(prev) && isFinal(r.status)) settled = true;
        setStatus(r.runId, { status: r.status, stopReason: r.stopReason, advanceable: r.advanceable });
      }
      if (settled) settledRef.current?.();
      idle.current = progressed ? 0 : idle.current + 1;
      // Automatic advance: only the run on screen, only while moving (queued or a lapsed lease). Paused waits for the Resume button.
      for (const r of body.runs) {
        const v = viewsRef.current[r.runId];
        if (r.runId === openRef.current && r.advanceable && moving(r.status) && !v?.broken && !document.hidden) void drive(r.runId);
      }
      if (body.pollAfterMs !== null) schedule(body.pollAfterMs);
    } catch {
      if (inflight.current !== req.ctl || !alive()) return;
      fails.current += 1;
      setOnline(false);
      backoffUntil.current = Date.now() + Math.min(MAX_BACKOFF_MS, 3000 * 2 ** Math.min(4, fails.current));
      schedule(0);
    } finally {
      if (inflight.current === req.ctl) inflight.current = null;
      if (queued.current && alive()) {
        queued.current = false;
        schedule(0);
      }
    }
  }, [drive, post, schedule, setStatus, setView, wipe]);
  useEffect(() => {
    tickRef.current = tick;
  }, [tick]);

  useEffect(() => {
    life.current = new AbortController();
    const onVis = () => {
      if (!document.hidden) kick();
    };
    document.addEventListener("visibilitychange", onVis);
    const onNet = () => kick();
    window.addEventListener("online", onNet);
    kick();
    return () => {
      life.current?.abort();
      if (timer.current) clearTimeout(timer.current.id);
      timer.current = null;
      inflight.current = null;
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("online", onNet);
    };
  }, [kick]);

  const follow = useCallback(
    (runId: string, status?: RunStatusInfo) => {
      if (status) setStatus(runId, status);
      setView(runId, (v) => v);
      kick();
    },
    [kick, setStatus, setView],
  );
  const seed = useCallback(
    (list: ({ runId: string } & RunStatusInfo)[]) => {
      for (const r of list) if (!statusRef.current[r.runId] || isFinal(r.status)) setStatus(r.runId, { status: r.status, stopReason: r.stopReason, advanceable: r.advanceable });
    },
    [setStatus],
  );
  const rebuild = useCallback(
    (runId: string) => {
      rebuilds.current.set(runId, 0);
      viewsRef.current = { ...viewsRef.current, [runId]: emptyRun(runId) };
      setViews(viewsRef.current);
      kick();
    },
    [kick],
  );

  const confirm = useCallback(
    async (runId: string, pendingId: string): Promise<ConfirmReply> => {
      try {
        // Resume carries the typed answer; the server validates it against THIS pending approval, its expiry and the gate, and re-checks authority.
        const r = await post(`/api/harness/runs/${runId}/resume`, { answer: { confirm: true, pendingId } }).p;
        if (r.ok) {
          void drive(runId);
          kick();
          return { ok: true };
        }
        const j = (await r.json().catch(() => ({}))) as { reason?: string };
        if (j.reason === "expired") return { ok: false, expired: true, error: "This approval expired, so nothing was changed. Cancel the run and start it again." };
        if (r.status === 403) return { ok: false, error: "You are not allowed to confirm this." };
        if (r.status === 400) return { ok: false, error: "That approval no longer matches this request. Refresh the run." };
        return { ok: false, error: "This run can no longer be confirmed. It may have been stopped or already confirmed." };
      } catch {
        return { ok: false, unknown: true, error: "No answer from the server. Your confirmation may or may not have gone through. Checking now; confirming again is safe." };
      }
    },
    [drive, kick, post],
  );

  const cancel = useCallback(
    async (runId: string) => {
      try {
        const r = await post(`/api/harness/runs/${runId}/cancel`).p;
        kick();
        return r.ok;
      } catch {
        return false;
      }
    },
    [kick, post],
  );

  return { views, statuses, online, signedOut, kick, follow, seed, drive, confirm, cancel, rebuild };
}
