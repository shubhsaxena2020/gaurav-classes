"use client";

import { useState } from "react";
import { Button } from "@/components/ui";

export function HostStart({ id, inRoom }: { id: string; inRoom?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <div>
    <Button size="lg" loading={busy} onClick={async () => {
      if (!window.confirm("Are you live on YouTube? Open this class and notify the batch now?")) return;
      setBusy(true);
      try {
        const res = await fetch("/api/live/" + id, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "start", confirmed: true }), signal: AbortSignal.timeout(15000) });
        if (res.ok) return location.assign("/classes/" + id);
        setError((await res.json()).error || "Could not open the class. Try again.");
      } catch { setError("Check your connection and try again."); }
      setBusy(false);
    }}>{inRoom ? "I am live, open the class" : "I am live now"}</Button>
    {error && <p role="alert" className="mt-2 text-sm text-bad">{error}</p>}
  </div>;
}
