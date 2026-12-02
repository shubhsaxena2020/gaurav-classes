"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui";

type State = "checking" | "unsupported" | "blocked" | "off" | "on" | "working";

/** Browsers want the VAPID key as bytes, not base64url text. */
function keyBytes(b64: string) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function post(url: string, body: unknown) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "Could not save. Please try again.");
}

export function PushOptIn({ publicKey, signedUpDevices }: { publicKey: string; signedUpDevices: number }) {
  const [state, setState] = useState<State>("checking");
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return alive && setState("unsupported");
      if (Notification.permission === "denied") return alive && setState("blocked");
      try {
        const reg = await navigator.serviceWorker.getRegistration("/");
        const existing = await reg?.pushManager.getSubscription();
        if (alive) setState(existing ? "on" : "off");
      } catch {
        if (alive) setState("off");
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  async function turnOn() {
    setError("");
    setState("working");
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") return setState(perm === "denied" ? "blocked" : "off");
      const reg = await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
      await post("/api/push/subscribe", sub.toJSON());
      setState("on");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not turn on alerts.");
      setState("off");
    }
  }

  async function turnOff() {
    setError("");
    setState("working");
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await post("/api/push/unsubscribe", { endpoint: sub.endpoint });
        await sub.unsubscribe();
      }
      setState("off");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not turn off alerts.");
      setState("on");
    }
  }

  return (
    <div className="space-y-3" data-testid="push-opt-in" data-state={state}>
      {state === "checking" && <p className="text-sm text-muted">Checking this device...</p>}
      {state === "unsupported" && <p className="text-sm">This browser cannot show alerts. On an iPhone, add the app to your Home Screen first, then open it from there.</p>}
      {state === "blocked" && <p className="text-sm">Alerts are blocked for this site in your browser settings. Allow notifications for this site, then come back here.</p>}
      {(state === "off" || state === "working") && (
        <>
          <p className="text-sm">Alerts are off on this device.</p>
          <Button type="button" onClick={turnOn} disabled={state === "working"} data-testid="push-on">
            Turn on alerts
          </Button>
        </>
      )}
      {state === "on" && (
        <>
          <p className="text-sm font-semibold text-ok" data-testid="push-is-on">
            Alerts are on for this device.
          </p>
          <Button type="button" variant="secondary" onClick={turnOff} data-testid="push-off">
            Turn off
          </Button>
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
      {signedUpDevices > 0 && (
        <p className="text-xs text-muted">
          {signedUpDevices} device{signedUpDevices === 1 ? "" : "s"} signed up on this login.
        </p>
      )}
    </div>
  );
}
