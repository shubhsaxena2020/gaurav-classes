import { demoLive, liveFetch } from "./live-provider";
import { and, eq, sql } from "drizzle-orm";
import { auditLog, users } from "@/db/schema";
import type { DB } from "@/db";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { normalizePhone } from "@/lib/phone";
import { parseMeeting } from "@/lib/meeting";
import { googleApi, makeMeet } from "./live-google";
import { discardBroadcast } from "./live-youtube";
import { sendTemplate } from "./live-whatsapp";
import type { Scope } from "./scope";

export const steps = ["google", "channel", "stream", "broadcast", "meet", "number", "template", "message"] as const;
export type Step = typeof steps[number];

async function meta<T>(path: string) {
  const res = await liveFetch("https://graph.facebook.com/v27.0/" + path, {
    headers: { Authorization: "Bearer " + process.env.WHATSAPP_TOKEN }, cache: "no-store", signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new UserError(res.status === 401 || res.status === 403
    ? "Meta refused access. Renew the token and grant WhatsApp management and messaging access."
    : "Meta could not find these details. Check the business account and phone number IDs.");
  return await res.json() as T;
}

async function checkNumber() {
  const id = process.env.WHATSAPP_PHONE_ID;
  if (!id || !process.env.WHATSAPP_TOKEN) throw new UserError("Your website manager needs to connect your WhatsApp number. Copy the setup list above.");
  const phone = await meta<{ id: string; code_verification_status: string; status: string }>(
    encodeURIComponent(id) + "?fields=id,code_verification_status,status");
  if (phone.id !== id || phone.code_verification_status !== "VERIFIED" || phone.status !== "CONNECTED")
    throw new UserError("Verify and connect this number in WhatsApp Manager.");
}

async function checkTemplate() {
  const account = process.env.WHATSAPP_BUSINESS_ID, name = process.env.WHATSAPP_TEMPLATE;
  if (!account || !name || !process.env.WHATSAPP_TOKEN)
    throw new UserError("Ask your website manager to connect the approved wording. Copy the setup list above.");
  const templates = await meta<{ data: { name: string; status: string; language: string; components: { type: string; text?: string }[] }[] }>(
    encodeURIComponent(account) + "/message_templates?fields=name,status,language,components&name=" + encodeURIComponent(name));
  const match = templates.data.find(t => t.name === name && t.language === "en" && t.status === "APPROVED");
  const fields = match?.components.find(c => c.type === "BODY")?.text?.match(/\{\{\d+\}\}/g);
  if (fields?.join() !== "{{1}},{{2}},{{3}}") throw new UserError("Approve an English template with three fields in order for the class title, date and time, and link.");
}

async function check(db: DB, id: string, phone: string, step: Step, origin: string) {
  if (demoLive()) throw new UserError("Demo mode keeps Google and WhatsApp offline. No message was sent.");
  if (step === "meet") {
    const url = await makeMeet(db, id);
    if (!parseMeeting(url || "", "meet")) throw new UserError("Google did not return a valid Meet link. Check access and try again.");
    return "Google created a Meet link. Nobody was invited.";
  }
  if (step === "number") { await checkNumber(); return "WhatsApp confirmed this number is connected."; }
  if (step === "template") { await checkTemplate(); return "Meta approved the English wording with three fields."; }
  if (step === "message") {
    const to = normalizePhone(phone);
    if (!to) throw new UserError("Set your own mobile number in your owner profile first.");
    await checkNumber();
    await checkTemplate();
    // Reserve a send before talking to Meta. Concurrent tabs must share the cooldown.
    await db.transaction(async tx => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, id)).for("update");
      const [recent] = await tx.select({ at: auditLog.createdAt }).from(auditLog).where(and(
        eq(auditLog.userId, id), eq(auditLog.action, "live.test_send"), sql`${auditLog.createdAt} > now() - interval '60 seconds'`)).limit(1);
      if (recent) throw new UserError("Wait 60 seconds between tests. Check your WhatsApp before sending another.");
      await tx.insert(auditLog).values({ userId: id, userName: "", action: "live.test_send", entity: "live_setup", entityId: "message" });
    });
    const result = await sendTemplate(to, ["Setup test", "No class is scheduled", new URL("/classes", origin).href]);
    if (result !== "accepted") throw new UserError(result === "unknown" ? "No receipt from Meta. Check your phone before trying again." : "Meta did not accept the message. Check the number and approved wording.");
    return "Meta accepted the test. Check your own WhatsApp for delivery.";
  }
  const api = await googleApi(db, id, "youtube", step === "google");
  if (step === "channel" || step === "google") {
    const channel = (await api<{ items: { id: string; status: { longUploadsStatus?: string } }[] }>("channels?part=id,status&mine=true")).items?.[0];
    if (!channel?.id) throw new UserError("No YouTube channel found. Connect the Google account that owns your channel.");
    if (step === "google") return "Google granted access to your YouTube channel.";
    if (channel.status.longUploadsStatus !== "allowed") throw new UserError("Long videos are not enabled. Verify the channel and check feature eligibility in YouTube Studio.");
    return "Long videos are enabled. Only YouTube Studio shows the phone verification record.";
  }
  if (step === "stream") {
    const page = await api<{ items: unknown[] }>("liveBroadcasts?part=id&broadcastStatus=upcoming&maxResults=1");
    if (!Array.isArray(page.items)) throw new UserError("YouTube did not confirm access. Check live streaming in Studio.");
    return "YouTube lets this channel access live broadcasts.";
  }
  const test = await api<{ id: string; status: { privacyStatus: string }; contentDetails: { enableEmbed: boolean } }>(
    "liveBroadcasts?part=snippet,status,contentDetails", { snippet: { title: "Live classes setup test", scheduledStartTime: new Date(Date.now()+3600000).toISOString() },
      status: { privacyStatus: "unlisted" }, contentDetails: { enableEmbed: true } });
  if (!test.id) throw new UserError("Check YouTube Studio for an unfinished setup test.");
  await discardBroadcast(db, id, test.id);
  if (test.status.privacyStatus !== "unlisted" || !test.contentDetails.enableEmbed) throw new UserError("Test removed. Allow embedding of unlisted broadcasts in Studio.");
  return "YouTube created and removed an unlisted test. No lesson was started.";
}

export async function checkSetup(db: DB, s: Scope, phone: string, step: Step, origin: string) {
  if (s.role !== "super_admin" || !steps.includes(step)) throw new AuthzError();
  let ok = false, detail: string;
  try { detail = await check(db, s.userId, phone, step, origin); ok = true; }
  catch (e) { detail = e instanceof UserError ? e.message : "The service did not respond. Check your connection and try again."; }
  await audit(db, { userId: s.userId, action: "live.setup", entity: "live_setup", entityId: step, details: { ok } });
  return { ok, detail };
}
