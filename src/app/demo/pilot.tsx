"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { ArrowUpRight, ChevronRight, Check } from "lucide-react";
import { Button, FormMessage } from "@/components/ui";
import { enterDemo, signInDemo, runDemoStep } from "./actions";

export function CodeForm() {
  const [state, action, pending] = useActionState(enterDemo, {});
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const code = new URLSearchParams(location.hash.slice(1)).get("code");
    if (code && input.current) {
      input.current.value = code;
      history.replaceState(history.state, "", location.pathname);
    }
  }, []);
  return <form action={action} className="space-y-4 rounded-2xl border border-line bg-surface p-6 shadow-card">
    <h1 className="text-2xl font-bold">Centre demo</h1>
    <label className="block text-sm font-semibold">Access code
      <input ref={input} name="code" type="password" required autoComplete="off" className="mt-2 block w-full rounded-xl border border-line p-3" />
    </label>
    <FormMessage state={state} />
    <Button className="w-full" loading={pending}>Open demo</Button>
    <p className="text-sm text-muted">This browser will remember access for seven days.</p>
  </form>;
}

export function Accounts({ accounts }: { accounts: { role: string; name: string; label: string }[] }) {
  const [state, action, pending] = useActionState(signInDemo, {});
  return (
    <form action={action} className="mt-4">
      <FormMessage state={state} />
      <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface shadow-card">
        {accounts.map(a => (
          <button key={a.role} name="role" value={a.role} disabled={pending} className="press flex w-full items-center gap-3 p-4 text-left hover:bg-brand-tint disabled:opacity-60">
            <span className="grid size-10 place-items-center rounded-full bg-brand-tint text-sm font-bold text-brand">{a.name.split(" ").map(n => n[0]).join("")}</span>
            <span className="flex-1"><strong className="block text-sm">{a.label}</strong><span className="text-sm text-muted">{a.name}</span></span>
            <ChevronRight className="size-4 text-muted" aria-hidden />
          </button>
        ))}
      </div>
    </form>
  );
}

const steps = ["Collect ₹500", "Save attendance", "Request admission", "Place a workbook order", "Confirm payment and issue its bill", "Submit a test"];

export function Show() {
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [refresh, refreshDay, refreshing] = useActionState(() => runDemoStep(-1, crypto.randomUUID()), {});
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  function start() {
    const run = crypto.randomUUID();
    setRunning(true);
    setDone([]);
    setError("");
    const startTime = Date.now();
    async function next(i: number) {
      try {
        const result = await runDemoStep(i, run);
        if (!result.ok) {
          setError(result.error ?? "The demo stopped.");
          setRunning(false);
          return;
        }
        setDone(prev => [...prev, result.message!]);
        if (i === steps.length - 1) setRunning(false);
        else timer.current = setTimeout(() => next(i + 1), Math.max(0, startTime + (i + 1) * 24000 - Date.now()));
      } catch {
        setRunning(false);
        setError("Connection interrupted. Check the dashboard before restarting.");
      }
    }
    void next(0);
  }

  return (
    <section className="space-y-3 rounded-2xl border border-line bg-surface p-5 shadow-card">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-bold">Gaurav Sir</h2>
        <a className="inline-flex items-center gap-1 text-sm font-bold text-brand" href="/dashboard" target="_blank" rel="noopener">Open dashboard <ArrowUpRight className="size-4" aria-hidden /></a>
      </div>
      <p className="text-sm text-muted">Keep this tab open and stay signed in as owner. Watch the live dashboard in another tab as six sample actions run over two minutes.</p>
      <div className="flex flex-wrap gap-4 text-sm font-bold text-brand">
        <a href="/live" target="_blank" rel="noopener">Live dashboard</a>
        <a href="/plan">Centre plan</a>
      </div>
      <ol aria-live="polite" className="space-y-2">
        {steps.map((step, i) => <li className="flex items-center gap-2 text-sm" key={step}>
          {done[i] ? <Check aria-hidden className="size-4 text-ok" /> : <span className="w-4 text-center text-muted">{i + 1}</span>}
          {done[i] ?? step}
        </li>)}
      </ol>
      {error && <FormMessage state={{ error }} />}
      <Button className="w-full" onClick={start} loading={running} disabled={refreshing}>{running ? "Demo in progress" : "Bring the centre to life"}</Button>
      <form action={refreshDay}>
        <Button className="w-full" variant="secondary" disabled={running} loading={refreshing}>Refresh sample day</Button>
        <FormMessage state={refresh} />
      </form>
    </section>
  );
}
