import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { auditLog } from "@/db/schema";
import { requirePath, requirePerm, scopeOf } from "@/lib/auth";
import { Card, LinkButton, PageHeader } from "@/components/ui";
import { googleStatus } from "@/server/live-google";
import { liveOrigin } from "@/server/live-origin";
import { checkSetup, steps, type Step } from "@/server/live-setup";
import { Check } from "./check";

async function runCheck(step: Step) {
  "use server";
  const owner = await requirePerm("system.view");
  return checkSetup(await getDb(), scopeOf(owner), owner.phone, step, await liveOrigin());
}

export default async function LiveSettings({ searchParams }: { searchParams: Promise<{ google?: string }> }) {
  const owner = await requirePath("/system");
  const db = await getDb();
  const google = await googleStatus(db, owner.id);
  const result = (await searchParams).google;
  const previous = await db.selectDistinctOn([auditLog.entityId], {
    step: auditLog.entityId, at: auditLog.createdAt, details: auditLog.details,
  }).from(auditLog).where(and(eq(auditLog.userId, owner.id), eq(auditLog.action, "live.setup")))
    .orderBy(auditLog.entityId, desc(auditLog.createdAt));
  const copy: Record<Step, [string, string, string]> = {
    google: ["Connect Google", google.missing.length ? "Add " + google.missing.join(", ") + " in your hosting settings. Enable the YouTube Data API and Google Meet API. Set the Google redirect address to " + await liveOrigin() + "/api/live/google." :
      google.youtube ? "An account is linked. Check that Google still grants access." : "Choose the Google account that owns the channel. Allow access to YouTube and Meet.", "Check Google access"],
    channel: ["Verify your channel", "Verify your phone with YouTube. This check looks for long video access. Confirm phone verification in Studio.", "Check channel access"],
    stream: ["Switch on live streaming", "Open YouTube Studio and choose Create, then Go live. The first activation can take up to 24 hours.", "Check live streaming"],
    broadcast: ["Try a broadcast", "Create an unlisted test and remove it immediately. No student gets a notice.", "Create and remove test"],
    number: ["Connect WhatsApp", "In WhatsApp Manager, register your number. In your hosting settings add WHATSAPP_PHONE_ID, WHATSAPP_BUSINESS_ID and WHATSAPP_TOKEN.", "Check number"],
    template: ["Get the wording approved", "Submit an English template in WhatsApp Manager. Use {{1}} for the class title, {{2}} for its date and time and {{3}} for the link. Save its name as WHATSAPP_TEMPLATE.", "Check approval"],
    message: ["Test your own number", "Send one WhatsApp test to your owner number ending in " + owner.phone.slice(-4) + ". Check the message on your phone. This does not sign families up.", "Send test to me"],
  };
  return <div className="max-w-3xl space-y-4">
    <PageHeader title="Live classes setup" subtitle="You can start now with a pasted link and dashboard notices. Connect each service when you need it." />
    <LinkButton href="/classes">Open live classes</LinkButton>
    {result && <p role="status">{result === "connected" ? "Google connected. Check access below." : "Google could not connect. Check the redirect address and grant access again."}</p>}
    {steps.map((step, i) => {
      const [title, detail, button] = copy[step];
      const row = previous.find(p => p.step === step);
      const ok = (row?.details as { ok?: boolean })?.ok === true;
      const last = row && (i > 3 || google.youtube) ? { ok, detail: "Last check " + row.at.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) + " IST. Check again after changing settings." } : undefined;
      return <section key={step} className="space-y-3">
        {(i === 0 || i === 4) && <h2 className="pt-2 text-xl font-bold">{i === 0 ? "YouTube and Google Meet" : "WhatsApp notices"}</h2>}
        <Card className="space-y-3 p-4 sm:p-5">
          <h3 className="flex items-center gap-3 text-lg font-bold"><span className="grid size-8 shrink-0 place-items-center rounded-full bg-brand-tint text-brand">{i + 1}</span>{title}</h3>
          <p className="wrap-anywhere">{detail}</p>
          {i === 0 && !google.missing.length && <a className="inline-flex min-h-11 items-center font-bold text-brand underline" href="/api/live/google?connect=1&setup=1">{google.youtube ? "Reconnect Google" : "Connect Google"}</a>}
          {i === 1 && <a className="inline-flex min-h-11 items-center font-bold text-brand underline" target="_blank" rel="noreferrer" href="https://www.youtube.com/verify">Verify with YouTube</a>}
          {i === 2 && <a className="inline-flex min-h-11 items-center font-bold text-brand underline" target="_blank" rel="noreferrer" href="https://studio.youtube.com/">Open YouTube Studio</a>}
          {i === 3 && <p className="text-sm text-muted">Private videos cannot play here, but unlisted videos can. Sign-in limits the classroom to your batch, though anyone with a copied YouTube link can watch the video.</p>}
          {i === 4 && <a className="inline-flex min-h-11 items-center font-bold text-brand underline" target="_blank" rel="noreferrer" href="https://business.facebook.com/wa/manage/home/">Open WhatsApp Manager</a>}
          <Check label={button} action={runCheck.bind(null, step)} last={last} />
        </Card>
      </section>;
    })}
  </div>;
}
