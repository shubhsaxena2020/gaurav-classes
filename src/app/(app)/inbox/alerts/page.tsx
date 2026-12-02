import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { requirePath } from "@/lib/auth";
import { deviceCount, vapidPublicKey } from "@/server/push";
import { PushOptIn } from "@/components/push-opt-in";
import { Card, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Phone alerts" };
export const dynamic = "force-dynamic";

/** Opt in to phone alerts for this device. Needs JavaScript (the browser push API); the inbox and /home work without it. 404 when push is not configured. */
export default async function AlertsPage() {
  const user = await requirePath("/inbox/alerts");
  const key = vapidPublicKey();
  if (!key) notFound();
  const devices = await deviceCount(await getDb(), user.id);
  return (
    <>
      <PageHeader title="Phone alerts" subtitle="Get a message on this phone when a class changes or a notice is posted." />
      <Card className="max-w-xl space-y-3 p-6">
        <PushOptIn publicKey={key} signedUpDevices={devices} />
        <ul className="list-disc space-y-1 pl-5 text-xs text-muted">
          <li>You get one alert per change, not one per class.</li>
          <li>Turn it on for each phone or computer you want alerts on. You can turn it off here at any time.</li>
          <li>An alert only says what the notice says. Open the app to see the full details in your Inbox.</li>
        </ul>
      </Card>
    </>
  );
}
