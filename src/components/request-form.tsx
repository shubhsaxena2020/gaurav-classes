"use client";

import { useState, type ReactNode } from "react";

/** Keep what was typed on a rejected request. Without JS the existing POST and redirect still work. */
export function RequestForm({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  return <form method="post" action="/api/requests/create" onSubmit={async e => {
    e.preventDefault();
    if (pending) return;
    const form = e.currentTarget;
    setPending(true);
    setError("");
    try {
      const result = await fetch(form.action, { method: "POST", body: new FormData(form) });
      const url = new URL(result.url);
      const message = url.searchParams.get("error");
      if (message) setError(message);
      else if (result.ok && url.searchParams.has("notice")) {
        window.location.assign(url);
        return;
      } else setError("Could not send. Check that you are signed in and try again.");
    } catch {
      setError("Check your connection and your request list before sending again.");
    }
    setPending(false);
  }}>
    <fieldset disabled={pending} className="min-w-0 space-y-3">{children}</fieldset>
    {pending && <p role="status" className="mt-2 text-sm">Sending…</p>}
    {error && <p role="alert" className="mt-2 text-sm font-semibold text-bad">{error}</p>}
  </form>;
}
