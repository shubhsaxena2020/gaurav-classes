"use client";

import { useState } from "react";
import { Button } from "@/components/ui";

export function CopyMessage({ text, label = "Copy message for the batch group" }: { text: string; label?: string }) {
  const [status, setStatus] = useState("");
  return <>
    <Button variant="secondary" size="sm" onClick={async () => {
      try { await navigator.clipboard.writeText(text); setStatus("Copied"); }
      catch { setStatus("Select and copy the message below"); }
    }}>{label}</Button>
    {status && <span role="status" className="text-sm">{status}</span>}
    {status.startsWith("Select") && <textarea aria-label={label} readOnly onFocus={e => e.target.select()} className="w-full" value={text} />}
  </>;
}
