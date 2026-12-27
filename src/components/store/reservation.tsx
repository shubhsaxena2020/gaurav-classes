"use client";

import { useActionState, useEffect, useState, type ReactNode } from "react";
import { submitReference } from "@/actions/store";
import { formatINR } from "@/lib/money";
import { Button, Card, Field, FormMessage, Input } from "@/components/ui";
import { PayQR, type Payee } from "./pay-qr";

export type Reservation = { number: string; total: number; expires: number; token: string };

export function ReservationForm({ order, payee, demo, children }: {
  order: Reservation; payee: Payee; demo: boolean; children: ReactNode;
}) {
  const [state, action, busy] = useActionState(submitReference, {});
  const [expired, setExpired] = useState(() => Date.now() >= order.expires);
  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), Math.max(0, order.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [order.expires]);
  if (state.ok) return children;
  return <Card className="mx-auto mt-8 max-w-lg space-y-4 p-5">
    <h1 className="t-page">Order {order.number}</h1>
    {expired ? <p>Reservation expired. If you paid, contact the centre with your order number and reference.</p> : <>
      <p>Pay {formatINR(order.total)} and enter your reference by {new Date(order.expires).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" })} IST.</p>
      {demo && <p className="text-sm text-warn">Sample QR. Do not send money.</p>}
      <PayQR payee={payee} amount={order.total} number={order.number} />
      <form action={action} className="space-y-3">
        <input type="hidden" name="token" value={order.token} /><input type="hidden" name="number" value={order.number} />
        <Field label="UPI reference (UTR)"><Input name="utr" required pattern="[a-zA-Z0-9]{6,35}" /></Field>
        <FormMessage state={state} /><Button loading={busy} className="w-full">Submit reference</Button>
      </form>
    </>}
    <Button variant="ghost" onClick={() => location.reload()}>Back to store</Button>
  </Card>;
}
