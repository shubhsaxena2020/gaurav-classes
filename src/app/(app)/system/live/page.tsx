import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { auditLog } from "@/db/schema";
import { requirePath, requirePerm, scopeOf } from "@/lib/auth";
import { Card, LinkButton, PageHeader } from "@/components/ui";
import { demoLive } from "@/server/live-provider";
import { whatsappEnabled } from "@/server/live-whatsapp";
import { googleStatus } from "@/server/live-google";
import { liveOrigin } from "@/server/live-origin";
import { checkSetup, steps, type Step } from "@/server/live-setup";
import { CopyMessage } from "@/components/live/copy-message";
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
  const demo = demoLive();
  const result = (await searchParams).google;
  const previous = await db.selectDistinctOn([auditLog.entityId], {
    step: auditLog.entityId, at: auditLog.createdAt, details: auditLog.details,
  }).from(auditLog).where(and(eq(auditLog.userId, owner.id), eq(auditLog.action, "live.setup")))
    .orderBy(auditLog.entityId, desc(auditLog.createdAt));
  const origin = await liveOrigin();
  const handoff = [
    "Please set up live classes for " + origin + ". Keep credentials in the hosting settings and out of messages.",
    "Set LIVE_ORIGIN to the public HTTPS address. Enable YouTube Data API v3 and Google Meet REST API. Register a Google OAuth web client with the redirect " + origin + "/api/live/google. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_TOKEN_KEY (32 random bytes encoded as base64).",
    "For WhatsApp Cloud API set WHATSAPP_PHONE_ID, WHATSAPP_BUSINESS_ID, WHATSAPP_TOKEN (management and messaging access) and WHATSAPP_TEMPLATE. Use an approved English body with {{1}} for title, {{2}} for details and {{3}} for the class link.",
    "Set CRON_SECRET and schedule GET " + origin + "/api/cron/jobs every minute with the private Authorization header Bearer <CRON_SECRET>. See docs/live-scheduler.md. Tell me when I can run the checks.",
  ].join("\n\n");
  const copy: Record<Step, [string, string, string]> = {
    google: ["Connect Google", google.missing.length ? "Ask your website manager to set up Google first. Copy the list above." :
      google.youtube ? "An account is linked. Check that Google still grants access." : "Choose the Google account that owns the channel. Allow access to YouTube and Meet.", "Check Google access"],
    channel: ["Verify your channel", "Verify your phone with YouTube. This check looks for long video access. Confirm phone verification in Studio.", "Check channel access"],
    stream: ["Switch on live streaming", "Open YouTube Studio and choose Create, then Go live. The first activation can take up to 24 hours.", "Check live streaming"],
    broadcast: ["Try a broadcast", "Create an unlisted test and remove it immediately. No student gets a notice.", "Create and remove test"],
    meet: ["Try a Meet link", "Allow Meet access when connecting Google. Create an empty meeting space. Nobody will be invited.", "Create test Meet link"],
    number: ["Connect WhatsApp", "Register your number in WhatsApp Manager. Ask your website manager to connect it here.", "Check number"],
    template: ["Get the wording approved", "Submit an English template in WhatsApp Manager. Use {{1}} for the class title, {{2}} for its date and time and {{3}} for the link. Give the approved template name to your website manager.", "Check approval"],
    message: ["Test your own number", "Send one WhatsApp test to your owner number ending in " + owner.phone.slice(-4) + ". Check the message on your phone. This does not sign families up.", "Send test to me"],
  };
  const groups: Partial<Record<Step, [string, string]>> = {
    google: ["YouTube Live", "No streaming fee. Google limits daily API requests. Without a connection, paste an unlisted video link and start the class yourself."],
    meet: ["Google Meet", "Creating a link is free. Free group calls last up to one hour with up to 100 people. For a longer lesson use a suitable Workspace plan or YouTube. You can also paste your own Meet link."],
    number: ["WhatsApp notices", "Meta may charge for each delivered template by category and country, including your test. Only opted-in numbers get automatic notices. Without WhatsApp, students still get dashboard notices."],
  };
  return <div className="max-w-3xl space-y-4">
    <PageHeader title="Live classes setup" subtitle="You can start now with a pasted link and dashboard notices. Connect each service when you need it." />
    <LinkButton href="/classes">Open live classes</LinkButton>
    <Card className="space-y-2 p-4">
      <h2 className="font-bold">Your website manager does this</h2>
      <p>Send this list to the person who runs your website. They connect the services and turn on reminders. You can then check each step here.</p>
      <CopyMessage text={handoff} label="Copy setup list" />
    </Card>
    {demo ? <p role="status">Demo mode keeps Google and WhatsApp offline. Checks and sending are disabled.</p> :
      result && <p role="status">{result === "connected" && (google.youtube || google.meet) ? "Account linked. Check each permission below." : "Google could not connect. Check the redirect address and grant access again."}</p>}
    {steps.map((step, i) => {
      const [title, detail, button] = copy[step];
      const row = previous.find(p => p.step === step);
      const ok = (row?.details as { ok?: boolean })?.ok === true;
      const group = groups[step];
      const configured = step === "meet" ? google.meet : i < 4 ? google.youtube : whatsappEnabled() && process.env.WHATSAPP_BUSINESS_ID;
      const last = row && configured ? { ok, detail: "Last check " + row.at.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) + " IST. Check again after changing settings." } : undefined;
      return <section key={step} className="space-y-3">
        {group && <><h2 className="pt-2 text-xl font-bold">{group[0]}</h2><p>{group[1]}</p></>}
        <Card className="space-y-3 p-4 sm:p-5">
          <h3 className="flex items-center gap-3 text-lg font-bold"><span className="grid size-8 shrink-0 place-items-center rounded-full bg-brand-tint text-brand">{i < 4 ? i + 1 : i === 4 ? 1 : i - 4}</span>{title}</h3>
          <p className="wrap-anywhere">{detail}</p>
          {i === 0 && !google.missing.length && (
            // OAuth needs a full browser navigation with no prefetch.
            // eslint-disable-next-line @next/next/no-html-link-for-pages
            <a className="inline-flex min-h-11 items-center font-bold text-brand underline" href="/api/live/google?connect=1&setup=1">{google.youtube ? "Reconnect Google" : "Connect Google"}</a>)}
          {i === 1 && <a className="inline-flex min-h-11 items-center font-bold text-brand underline" target="_blank" rel="noreferrer" href="https://www.youtube.com/verify">Verify with YouTube</a>}
          {i === 2 && <a className="inline-flex min-h-11 items-center font-bold text-brand underline" target="_blank" rel="noreferrer" href="https://studio.youtube.com/">Open YouTube Studio</a>}
          {i === 3 && <p className="text-sm text-muted">Private videos cannot play here, but unlisted videos can. Sign-in limits the classroom to your batch, though anyone with a copied YouTube link can watch the video.</p>}
          {step === "number" && <a className="inline-flex min-h-11 items-center font-bold text-brand underline" target="_blank" rel="noreferrer" href="https://business.facebook.com/wa/manage/home/">Open WhatsApp Manager</a>}
          {!demo && <Check limit={step === "message"} label={button} action={runCheck.bind(null, step)} last={last} />}
        </Card>
      </section>;
    })}
  </div>;
}
