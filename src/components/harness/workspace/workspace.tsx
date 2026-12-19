"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ClipboardList, RefreshCw, ShieldAlert, Sparkles, WifiOff } from "lucide-react";
import { launchSkillAction, workspaceSnapshotAction, type WorkspaceSnapshot } from "@/actions/harness";
import { Badge, Button, Card, EmptyState, Field, Input, Select } from "@/components/ui";
import { cn } from "@/lib/utils";
import { statusBadge } from "./reducer";
import { RunView } from "./run-view";
import type { SkillDef } from "./skills";
import { isFinal, useRunPoller } from "./use-run-poller";

const when = (iso: string) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

function SkillCard({ skill, blocked, onStarted, onGate }: { skill: SkillDef; blocked: boolean; onStarted: (runId: string) => void; onGate: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const formId = `skill-${skill.id}`;
  return (
    <Card className="p-4" data-testid="harness-skill" data-skill={skill.id}>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="break-words text-sm font-bold">{skill.title}</h3>
          {skill.effect === "write" ? <Badge tone="warn" className="whitespace-nowrap">Asks before saving</Badge> : <Badge tone="neutral" className="whitespace-nowrap">Read only</Badge>}
        </div>
        <p className="mt-1 text-xs text-muted">{skill.blurb}</p>
      </div>
      {!open ? (
        <Button type="button" size="sm" variant="secondary" className="mt-3" disabled={blocked} title={blocked ? "The emergency stop is on" : undefined} aria-controls={formId} aria-expanded={false} onClick={() => setOpen(true)} data-testid="harness-skill-open">
          Set up
        </Button>
      ) : (
        <form
          id={formId}
          className="mt-3 space-y-3"
          noValidate
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy || blocked) return;
            setBusy(true);
            setErr(null);
            setFieldErrors({});
            const fd = new FormData(e.currentTarget);
            const raw: Record<string, unknown> = {};
            for (const f of skill.fields) raw[f.id] = fd.get(f.id) ?? undefined;
            const r = await launchSkillAction(skill.id, raw).catch(() => ({ ok: false as const, error: "No connection. Nothing was started. Try again." }));
            setBusy(false);
            if (r.ok) {
              setOpen(false);
              onStarted(r.runId);
            } else {
              setErr(r.error);
              setFieldErrors(("fieldErrors" in r && r.fieldErrors) || {});
              if ("gate" in r && r.gate) onGate();
            }
          }}
        >
          {skill.fields.map((f) =>
            f.kind === "select" ? (
              <Field key={f.id} label={f.label} error={fieldErrors[f.id]}>
                <Select name={f.id} defaultValue={f.default} aria-invalid={!!fieldErrors[f.id]}>
                  {f.options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <Field key={f.id} label={f.label} hint={f.hint} error={fieldErrors[f.id]}>
                <Input name={f.id} type="number" inputMode="numeric" min={f.min} max={f.max} defaultValue={f.default} aria-invalid={!!fieldErrors[f.id]} />
              </Field>
            ),
          )}
          {skill.fields.length === 0 && <p className="text-xs text-muted">Nothing to set. It runs on today&apos;s data.</p>}
          {err && (
            <p role="alert" className="rounded-lg bg-bad-tint px-3 py-2 text-sm font-medium text-bad">
              {err}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" loading={busy} disabled={blocked} data-testid="harness-skill-start">
              Start
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
              Close
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

export function Workspace({ skills, initial }: { skills: SkillDef[]; initial: WorkspaceSnapshot | null }) {
  const [snap, setSnap] = useState<WorkspaceSnapshot | null>(initial);
  const [loadError, setLoadError] = useState(initial === null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [gateSeen, setGateSeen] = useState(false);
  const initialStatuses = useMemo(() => Object.fromEntries((initial?.runs ?? []).map((r) => [r.runId, { status: r.status, stopReason: r.stopReason, advanceable: r.advanceable }])), [initial]);
  const refreshRef = useRef<() => void>(() => {});
  const onSettled = useCallback(() => refreshRef.current(), []);
  const poller = useRunPoller({ openId, initial: initialStatuses, onSettled });
  const { follow } = poller;
  const titleOf = useCallback((purpose: string) => skills.find((s) => `skill:${s.id}` === purpose)?.title ?? (purpose.startsWith("skill:") ? "Skill run" : purpose), [skills]);
  const refreshing = useRef(false);

  const refresh = useCallback(async () => {
    if (refreshing.current) return;
    refreshing.current = true;
    const s = await workspaceSnapshotAction().catch(() => null);
    refreshing.current = false;
    if (s) {
      setSnap(s);
      setLoadError(false);
      setGateSeen(false);
      for (const r of s.runs) follow(r.runId, { status: { status: r.status, stopReason: r.stopReason, advanceable: r.advanceable } });
    } else setLoadError(true);
  }, [follow]);

  useEffect(() => {
    refreshRef.current = () => void refresh();
    // The gate and the list can change under us (another tab, another admin), so check every 20 s while the page is visible.
    const t = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 20_000);
    return () => clearInterval(t);
  }, [refresh]);

  const gateOn = (snap?.gate.engaged ?? false) || gateSeen;
  const runs = snap?.runs ?? [];
  const open = openId ? poller.views[openId] : undefined;
  const openRun = runs.find((r) => r.runId === openId);
  const openTitle = titleOf(openRun?.purpose || open?.purpose || "") || "Run";

  const onStarted = (runId: string) => {
    setOpenId(runId);
    const status = { status: "queued", stopReason: null, advanceable: true };
    setSnap((s) => (s ? { ...s, runs: [{ runId, purpose: "", status: "queued", stopReason: null, lastSeq: 0, createdAt: new Date().toISOString(), advanceable: true }, ...s.runs] } : s));
    follow(runId, { auto: true, status });
    void poller.drive(runId);
    // The list row needs the real purpose; fetch it once the first events are in.
    setTimeout(() => void refresh(), 800);
  };
  const openRunById = (runId: string) => {
    setOpenId(runId);
    follow(runId);
  };

  return (
    <div className="space-y-4">
      {gateOn && (
        <p role="alert" className="flex items-start gap-2 rounded-xl border border-bad/30 bg-bad-tint px-4 py-3 text-sm font-semibold text-bad" data-testid="harness-gate-banner">
          <ShieldAlert className="mt-0.5 size-5 shrink-0" aria-hidden />
          <span>The emergency stop is on. Nothing new can start and running work was stopped. The owner can turn it off.{snap?.gate.reason ? ` Reason: ${snap.gate.reason}` : ""}</span>
        </p>
      )}
      {!poller.online && (
        <p role="status" className="flex items-center gap-2 rounded-xl border border-warn/30 bg-warn-tint px-4 py-2 text-sm font-medium text-warn" data-testid="harness-offline">
          <WifiOff className="size-4 shrink-0" aria-hidden /> Connection lost. Retrying. Anything you already confirmed is safe on the server.
        </p>
      )}
      {poller.signedOut && (
        <p role="alert" className="rounded-xl border border-bad/30 bg-bad-tint px-4 py-2 text-sm font-medium text-bad">
          Your session ended. Sign in again to continue.
        </p>
      )}
      {loadError && (
        <Card className="flex flex-wrap items-center justify-between gap-3 p-4" data-testid="harness-load-error">
          <p className="min-w-0 text-sm">The workspace could not load your runs. Starting a skill may still work.</p>
          <Button type="button" size="sm" variant="secondary" onClick={() => void refresh()}>
            <RefreshCw className="size-4" aria-hidden /> Try again
          </Button>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <div className={cn("min-w-0 space-y-4", openId && "hidden lg:block lg:space-y-4")}>
          <section aria-labelledby="skills-h" className="space-y-3">
            <h2 id="skills-h" className="flex items-center gap-2 text-sm font-bold">
              <Sparkles className="size-4 text-brand" aria-hidden /> Start something
            </h2>
            {skills.length === 0 ? <EmptyState title="No skills for your role yet" body="Skills appear here when your role is allowed to use them." /> : skills.map((s) => <SkillCard key={s.id} skill={s} blocked={gateOn} onStarted={onStarted} onGate={() => setGateSeen(true)} />)}
          </section>

          <section aria-labelledby="runs-h" className="space-y-3">
            <h2 id="runs-h" className="flex items-center gap-2 text-sm font-bold">
              <ClipboardList className="size-4 text-brand" aria-hidden /> Recent runs
            </h2>
            {runs.length === 0 ? (
              <EmptyState title="No runs yet" body="Start a skill above. Its steps and result will show here." />
            ) : (
              <ul className="space-y-2" data-testid="harness-runs">
                {runs.map((r) => {
                  const st = poller.statuses[r.runId] ?? { status: r.status, stopReason: r.stopReason };
                  const b = statusBadge(st.status, st.stopReason);
                  return (
                    <li key={r.runId}>
                      <button
                        type="button"
                        onClick={() => openRunById(r.runId)}
                        aria-current={openId === r.runId ? "true" : undefined}
                        className={cn("flex min-h-12 w-full items-center justify-between gap-3 rounded-xl border bg-surface px-3 py-2 text-left hover:border-brand/40 hover:bg-brand-tint", openId === r.runId ? "border-brand" : "border-line")}
                        data-testid="harness-run-row"
                        data-run={r.runId}
                      >
                        <span className="min-w-0">
                          <span className="block break-words text-sm font-semibold">{titleOf(r.purpose || poller.views[r.runId]?.purpose || "")}</span>
                          <span className="block text-xs text-muted">{when(r.createdAt)}</span>
                        </span>
                        <Badge tone={b.tone}>{b.label}</Badge>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        <div className={cn("min-w-0", !openId && "hidden lg:block")}>
          {openId && open ? (
            <RunView
              view={open}
              info={poller.statuses[openId]}
              title={openTitle}
              gateOn={gateOn}
              onBack={() => setOpenId(null)}
              onConfirm={(pendingId) => poller.confirm(openId, pendingId)}
              onCancel={async () => {
                const ok = await poller.cancel(openId);
                void refresh();
                return ok;
              }}
              onResume={() => void poller.drive(openId)}
            />
          ) : (
            <Card className="p-6" data-testid="harness-empty-run">
              <EmptyState title="Pick a skill to start" body="When a run starts you will see each step here as it happens, and anything that needs your OK." />
            </Card>
          )}
        </div>
      </div>
      {runs.some((r) => !isFinal(poller.statuses[r.runId]?.status ?? r.status)) && <p className="sr-only">Some runs are still going. This page checks for updates every few seconds.</p>}
    </div>
  );
}
