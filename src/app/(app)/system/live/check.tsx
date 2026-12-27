"use client";

import { useActionState } from "react";
import { Badge, Button } from "@/components/ui";

type Result = { ok: boolean; detail: string };
export function Check({ label, action, last }: { label: string; action: () => Promise<Result>; last?: Result }) {
  const [result, run, busy] = useActionState(action, last);
  return <form action={run} className="space-y-2">
    <div className="flex flex-wrap items-center gap-3">
      <Button type="submit" loading={busy} className="min-h-11">{label}</Button>
      <Badge tone={result?.ok ? "ok" : "warn"}>{busy ? "Checking…" : result?.ok ? "Checked" : result ? "Needs attention" : "Not checked"}</Badge>
    </div>
    <p role="status" className="text-sm wrap-anywhere">{result?.detail}</p>
  </form>;
}
