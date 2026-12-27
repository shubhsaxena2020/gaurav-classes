"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";

export function HostStart({ id, inRoom }: { id: string; inRoom?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <div>
    <Button size="lg" loading={busy} onClick={async () => {
      if (!window.confirm("Are you live on YouTube? Open this class and notify the batch now?")) return;
      setBusy(true);
      try {
        const res = await fetch("/api/live/" + id, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "start", confirmed: true }), signal: AbortSignal.timeout(15000) });
        if (res.ok) {
          if (!inRoom) router.push("/classes/" + id);
          router.refresh();
          return;
        }
        setError((await res.json()).error || "Could not open the class. Try again.");
      } catch { setError("Check your connection and try again."); }
      setBusy(false);
    }}>{inRoom ? "I am live, open the class" : "I am live now"}</Button>
    {error && <p role="alert" className="mt-2 text-sm text-bad">{error}</p>}
  </div>;
}
