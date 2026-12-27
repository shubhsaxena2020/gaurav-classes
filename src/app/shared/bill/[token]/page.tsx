import { notFound } from "next/navigation";
import { getDb, isDemoMode } from "@/db";
import { sharedBill } from "@/server/store-bills";
import { BillPaper } from "@/components/store/bill-paper";

export const dynamic = "force-dynamic";
export const metadata = { title: "Shared bill", robots: { index: false, follow: false }, referrer: "no-referrer" as const };

export default async function SharedBill({ params }: { params: Promise<{ token: string }> }) {
  const bill = await sharedBill(await getDb(), (await params).token);
  if (!bill) notFound();
  return <main className="mx-auto max-w-3xl px-4 py-6">
    <BillPaper bill={bill} payee={{ vpa: "", payee: "" }} demo={isDemoMode() || process.env.DEMO_PILOT === "1"} />
  </main>;
}
