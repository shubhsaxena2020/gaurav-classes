import { getDb } from "@/db";
import { requirePath } from "@/lib/auth";
import { Badge, Card, LinkButton, PageHeader } from "@/components/ui";
import { googleStatus } from "@/server/live-google";
import { listBroadcasts } from "@/server/live-youtube";
import { whatsappEnabled } from "@/server/live-whatsapp";
import { pushEnabled } from "@/server/push";

export default async function LiveSettings() {
  const user = await requirePath("/system");
  const db = await getDb();
  const google = await googleStatus(db, user.id);
  const streams = google.youtube ? await listBroadcasts(db, user.id).catch(() => null) : null;
  const sample = streams?.[0];
  const checks = [
    ["YouTube connected", google.youtube && !!streams, google.missing.length
      ? "Ask your administrator to set " + google.missing.join(", ") + "."
      : "Connect your channel from Live classes. Reconnect if the check fails."],
    ["Channel can stream", !!sample, sample ? "Found a live or scheduled broadcast on this channel." : "Enable live streaming in YouTube Studio and schedule a test broadcast to check."],
    ["Embedding allowed", !!sample?.embed, sample ? "Check Allow embedding for “" + sample.title + "” in Studio. Each video has its own setting." : "Schedule a broadcast and turn on Allow embedding so students can watch here."],
    ["WhatsApp set up", whatsappEnabled(), "Add the centre’s WhatsApp details and approved message template. Record consent for each family."],
    ["Alerts set up", pushEnabled(), "Set up browser notifications and ask students to enable alerts on their devices."],
  ] as const;
  return <>
    <PageHeader title="What to set up" subtitle="Checks use your connected channel and the centre’s settings. No messages are sent." />
    <Card className="mb-4 max-w-2xl divide-y divide-line">
      {checks.map(([label, ready, detail]) => <section key={label} className="p-4">
        <div className="flex flex-wrap justify-between gap-2"><h2 className="font-bold">{label}</h2>
          <Badge tone={ready ? "ok" : "warn"}>{ready ? "Checked" : "Needs checking"}</Badge></div>
        <p className="mt-1 text-sm text-muted wrap-anywhere">{detail}</p>
      </section>)}
    </Card>
    <LinkButton href="/classes">Live classes</LinkButton>
  </>;
}
