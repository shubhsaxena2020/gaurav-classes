"use client";

import { useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui";

export function BillShare({ token, phone, message }: { token: string; phone: string; message: string }) {
  const origin = useSyncExternalStore(() => () => {}, () => location.origin, () => "");
  const url = origin ? origin + "/shared/bill/" + token : "";
  const [status, setStatus] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setStatus("Link copied");
    } catch { setStatus("Use the link menu above to copy the address."); }
  }
  return <div className="space-y-2 border-t border-line pt-3">
    <p className="text-xs font-bold">Public bill link</p>
    <a className="block text-sm font-semibold text-brand underline" target="_blank" rel="noreferrer" href={url || undefined}>View shared bill<span className="sr-only"> {url}</span></a>
    <p className="text-xs text-muted">Anyone with this link can view the bill. The name is masked and the phone is hidden.</p>
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" size="sm" variant="secondary" disabled={!url} onClick={copy}>Copy link</Button>
      {url && <a className="text-sm font-bold text-brand" target="_blank" rel="noreferrer"
        href={"https://wa.me/" + (phone ? "91" + phone : "") + "?text=" + encodeURIComponent(message + "\n" + url)}>Open in WhatsApp</a>}
    </div>
    <div role="status" className="text-xs">{status}</div>
  </div>;
}
