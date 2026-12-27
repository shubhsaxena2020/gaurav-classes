"use client";

import { useActionState, useEffect, useState } from "react";
import { Badge, Button } from "@/components/ui";

type Result = { ok: boolean; detail: string };
export function Check({ label, action, last, limit }: { label: string; limit?: boolean; action: () => Promise<Result>; last?: Result }) {
  const [result, run, busy] = useActionState(action, last);
  const [locked, setLocked] = useState(false);
  useEffect(() => {
    if (!locked) return;
    const timer = setTimeout(() => setLocked(false), 60000);
    return () => clearTimeout(timer);
  }, [locked]);
  return <form action={run} onSubmit={() => { if (limit) setLocked(true); }} className="space-y-2">
    <div className="flex flex-wrap items-center gap-3">
      <Button type="submit" disabled={locked} loading={busy} className="min-h-11">{label}</Button>
      <Badge tone={result?.ok ? "ok" : "warn"}>{busy ? "Checking…" : result?.ok ? "Checked" : result ? "Needs attention" : "Not checked"}</Badge>
    </div>
    {locked && <p className="text-sm">Wait one minute before sending another test.</p>}
    <p role="status" className="text-sm wrap-anywhere">{result?.detail}</p>
  </form>;
}
