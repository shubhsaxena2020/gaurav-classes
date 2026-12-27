"use client";

import { useState } from "react";
import { Button } from "@/components/ui";

export function CopyMessage({ text }: { text: string }) {
  const [status, setStatus] = useState("");
  return <>
    <Button variant="secondary" size="sm" onClick={async () => {
      try { await navigator.clipboard.writeText(text); setStatus("Copied"); }
      catch { setStatus("Select and copy the message below"); }
    }}>Copy message for the batch group</Button>
    {status && <span role="status" className="text-sm">{status}</span>}
    {status.startsWith("Select") && <textarea aria-label="Batch message" readOnly onFocus={e => e.target.select()} className="w-full" value={text} />}
  </>;
}
