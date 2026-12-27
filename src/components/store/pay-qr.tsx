"use client";
import QRCode from "qrcode";
import { upiLink } from "@/lib/money";

export type Payee = { vpa: string; payee: string };
export function PayQR({ payee, amount, number }: { payee: Payee; amount: number; number?: string }) {
  if (!payee.vpa || amount <= 0) return null;
  const qr = QRCode.create(upiLink({ vpa: payee.vpa, payeeName: payee.payee || "Gaurav Classes", amountPaise: amount, note: number }));
  const n = qr.modules.size;
  let path = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (qr.modules.get(y, x)) path += "M" + x + " " + y + "h1v1h-1Z";
  }
  return <div className="text-center text-[10px] wrap-anywhere">
    <svg aria-label="UPI payment QR" role="img" viewBox={[-4,-4,n+8,n+8].join(" ")} width="112" height="112" className="mx-auto max-w-full" shapeRendering="crispEdges">
      <rect x="-4" y="-4" width={n+8} height={n+8} fill="white" /><path d={path} fill="black" />
    </svg>{payee.vpa}
  </div>;
}
