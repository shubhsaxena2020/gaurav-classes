"use client";

/**
 * The workspace's one network loop (WP-02 contract, no SSE): a single POST /api/harness/runs/poll carries every followed run with its
 * last-seen seq. The reply says when to ask again (about 3 s while something moves, backing off on silence, null when idle). On a
 * failed request the delay doubles up to 30 s and `online` goes false until a request succeeds. When a run can be advanced
 * (queued, a lapsed lease, or paused after a unit) and the user is watching it, this hook asks the server for the next unit; the
 * server decides whether that is allowed. Nothing runs unless this signed-in browser asks.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { applyEvents, emptyRun, toEnvelope, type RunView } from "./reducer";

export type RunStatusInfo = { status: string; stopReason: string | null; advanceable: boolean };
type PolledRun = { runId: string; status: string; stopReason: string | null; lastSeq: number; advanceable: boolean; needsResume: boolean; events: { seq: number; type: string; at: string; data: unknown }[] };
type PollReply = { ok: true; runs: PolledRun[]; pollAfterMs: number | null; throttled?: boolean } | { ok: false };

const MIN_GAP_MS = 2600; // the server refuses polls closer than 2.5 s
const MAX_BACKOFF_MS = 30_000;
const post = (url: string, body?: unknown) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store" });

export type Poller = {
  views: Record<string, RunView>;
  statuses: Record<string, RunStatusInfo>;
  online: boolean;
  signedOut: boolean;
  /** Ask for the next poll as soon as the server allows (after launch, confirm, cancel, resume). */
  kick(): void;
  /** Follow a run from seq 0 (opening an old run) or after launching one. `auto` lets the hook continue it unit after unit. */
  follow(runId: string, opts?: { auto?: boolean; status?: RunStatusInfo }): void;
  /** Resume (when paused) then advance one unit. */
  drive(runId: string): Promise<void>;
  confirm(runId: string, pendingId: string): Promise<{ ok: boolean; error?: string }>;
  cancel(runId: string): Promise<boolean>;
};

/** `onSettled` runs when any followed run reaches a final state, so the lists and the gate banner can refresh. */
export function useRunPoller(opts: { openId: string | null; initial: Record<string, RunStatusInfo>; onSettled?: () => void }): Poller {
  const [views, setViews] = useState<Record<string, RunView>>({});
  const [statuses, setStatuses] = useState<Record<string, RunStatusInfo>>(opts.initial);
  const [online, setOnline] = useState(true);
  const [signedOut, setSignedOut] = useState(false);
  const viewsRef = useRef(views);
  const statusRef = useRef(statuses);
  const auto = useRef(new Set<string>());
  const inflight = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastAt = useRef(0);
  const idle = useRef(0);
  const fails = useRef(0);
  const openRef = useRef(opts.openId);
  const stopped = useRef(false);
  const settledRef = useRef(opts.onSettled);
  const tickRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    openRef.current = opts.openId;
    settledRef.current = opts.onSettled;
  }, [opts.openId, opts.onSettled]);

  const schedule = useCallback((ms: number | null) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = undefined;
    if (ms === null || stopped.current) return;
    timer.current = setTimeout(() => void tickRef.current(), Math.max(0, ms));
  }, []);
  const kick = useCallback(() => {
    idle.current = 0;
    schedule(Math.max(0, MIN_GAP_MS - (Date.now() - lastAt.current)));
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

  const drive = useCallback(
    async (runId: string) => {
      if (inflight.current.has(runId)) return;
      inflight.current.add(runId);
      try {
        if (statusRef.current[runId]?.status === "paused") {
          const r = await post(`/api/harness/runs/${runId}/resume`);
          if (!r.ok) return;
        }
        await post(`/api/harness/runs/${runId}/advance`);
      } catch {
        // The next poll shows the truth; a dropped request just means no progress yet.
      } finally {
        inflight.current.delete(runId);
        kick();
      }
    },
    [kick],
  );

  const tick = useCallback(async () => {
    if (stopped.current) return;
    if (typeof document !== "undefined" && document.hidden) return; // resumed by visibilitychange
    const ids = new Set<string>();
    for (const [id, s] of Object.entries(statusRef.current)) if (!isFinal(s.status)) ids.add(id);
    const open = openRef.current;
    if (open && !viewsRef.current[open]?.terminal) ids.add(open);
    const cursors = [...ids].slice(0, 8).map((runId) => ({ runId, afterSeq: viewsRef.current[runId]?.lastSeq ?? 0 }));
    if (!cursors.length) return;
    lastAt.current = Date.now();
    try {
      const res = await post("/api/harness/runs/poll", { cursors, idleStreak: idle.current });
      if (res.status === 401 || res.status === 403) {
        setSignedOut(true);
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as PollReply;
      if (!body.ok) throw new Error("denied");
      fails.current = 0;
      setOnline(true);
      let anyNew = false;
      let settled = false;
      for (const r of body.runs) {
        if (r.events.length) {
          anyNew = true;
          setView(r.runId, (v) => applyEvents(v, r.events.map((e) => toEnvelope(r.runId, e))));
        } else if (!viewsRef.current[r.runId]) setView(r.runId, (v) => v);
        const before = statusRef.current[r.runId]?.status;
        if (before && !isFinal(before) && isFinal(r.status)) settled = true;
        setStatus(r.runId, { status: r.status, stopReason: r.stopReason, advanceable: r.advanceable });
      }
      if (settled) settledRef.current?.();
      idle.current = anyNew ? 0 : idle.current + 1;
      // Continue the run the user is watching (or launched here); anything else waits for the Resume button.
      for (const r of body.runs) {
        const mine = r.runId === openRef.current || auto.current.has(r.runId);
        const go = r.advanceable && (r.status === "queued" || r.status === "running" || (r.status === "paused" && auto.current.has(r.runId)));
        if (mine && go) void drive(r.runId);
      }
      schedule(body.pollAfterMs);
    } catch {
      fails.current += 1;
      setOnline(false);
      schedule(Math.min(MAX_BACKOFF_MS, 3000 * 2 ** Math.min(4, fails.current)));
    }
  }, [drive, schedule, setStatus, setView]);
  useEffect(() => {
    tickRef.current = tick;
  }, [tick]);

  useEffect(() => {
    stopped.current = false;
    const onVis = () => {
      if (!document.hidden) kick();
    };
    document.addEventListener("visibilitychange", onVis);
    const onNet = () => kick();
    window.addEventListener("online", onNet);
    kick();
    return () => {
      stopped.current = true;
      if (timer.current) clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("online", onNet);
    };
  }, [kick]);

  const follow = useCallback(
    (runId: string, o?: { auto?: boolean; status?: RunStatusInfo }) => {
      if (o?.auto) auto.current.add(runId);
      if (o?.status) setStatus(runId, o.status);
      setView(runId, (v) => v);
      kick();
    },
    [kick, setStatus, setView],
  );

  const confirm = useCallback(
    async (runId: string, pendingId: string) => {
      try {
        // Resume carries the answer; the server re-checks authority and the gate, and the step re-checks the right to write.
        const r = await post(`/api/harness/runs/${runId}/resume`, { answer: { confirm: true, pendingId } });
        if (!r.ok) return { ok: false, error: r.status === 409 ? "This run can no longer be confirmed. It may have been stopped." : r.status === 403 ? "You are not allowed to confirm this." : "That did not go through. Try again." };
        auto.current.add(runId);
        void drive(runId);
        kick();
        return { ok: true };
      } catch {
        return { ok: false, error: "No connection. Nothing was changed. Try again when you are back online." };
      }
    },
    [drive, kick],
  );

  const cancel = useCallback(
    async (runId: string) => {
      try {
        const r = await post(`/api/harness/runs/${runId}/cancel`);
        auto.current.delete(runId);
        kick();
        return r.ok;
      } catch {
        return false;
      }
    },
    [kick],
  );

  return { views, statuses, online, signedOut, kick, follow, drive, confirm, cancel };
}

export const isFinal = (status: string): boolean => ["completed", "failed", "cancelled", "killed", "budget_exceeded", "deadline", "hop_cap", "denied"].includes(status);
