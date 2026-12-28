import { demoLive, liveFetch } from "./live-provider";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { liveClasses, liveWa, liveWaConsent, notificationEvents, notificationRecipients as recipients, students } from "@/db/schema";
import { normalizePhone } from "@/lib/phone";
import { todayIST } from "@/lib/money";
import { members } from "./live-members";
import { enqueue, registerJob } from "./jobs";
import { rowsOf } from "./rows";

export const whatsappEnabled = () => !demoLive() && !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_ID && process.env.WHATSAPP_TEMPLATE);

export function liveAudience(batchId: string) {
  return and(eq(students.active, true), isNull(students.deletedAt),
    sql`(${students.id}, ${students.branchId}) in ${members(sql`${batchId}::uuid`, sql`${todayIST()}::date`)}`);
}

export async function queueWhatsapp(tx: DB, eventId: string) {
  if (!whatsappEnabled()) return;
  const rows = await tx.execute(sql`
    insert into live_wa (event_id, phone)
    select distinct r.event_id, c.phone from notification_recipients r
    join live_wa_consent c on c.student_id = r.student_id
    where r.event_id = ${eventId}::uuid and r.role = 'student' and r.wa_sent_at is null
    on conflict do nothing returning event_id`);
  if (rowsOf(rows).length) {
    await enqueue(tx, { kind: "live_whatsapp", key: "live_whatsapp:" + eventId, payload: { eventId } });
  }
}

export async function sendTemplate(phone: string, fields: string[]) {
  const res = await liveFetch("https://graph.facebook.com/v27.0/" + encodeURIComponent(process.env.WHATSAPP_PHONE_ID!) + "/messages", {
    method: "POST", signal: AbortSignal.timeout(7000), cache: "no-store",
    headers: { Authorization: "Bearer " + process.env.WHATSAPP_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: "91" + phone, type: "template",
      template: { name: process.env.WHATSAPP_TEMPLATE, language: { code: "en" },
        components: [{ type: "body", parameters: fields.map(text => ({ type: "text", text: text.replace(/\s+/g, " ") })) }] } }),
  }).catch(() => null);
  // A lost reply might already have created a message. Never automatically repeat an ambiguous acceptance.
  if (!res) return "unknown";
  const data = await res.json().catch(() => null);
  if (res.ok) return data?.messages?.[0]?.id ? "accepted" : "unknown";
  if (res.status === 429) {
    const value = res.headers.get("Retry-After") || "";
    const seconds = Number(value) || Math.ceil((Date.parse(value) - Date.now()) / 1000);
    return Math.max(15, seconds || 0);
  }
  return res.status >= 500 || data?.error?.is_transient ? "retry" : "failed";
}

async function deliver(db: DB, eventId: string, phones: string[]) {
  const where = and(eq(liveWa.eventId, eventId), inArray(liveWa.phone, phones), inArray(liveWa.status, ["queued", "retry"]));
  const [event] = await db.select({ title: notificationEvents.title, body: notificationEvents.body, kind: notificationEvents.kind, room: liveClasses })
    .from(notificationEvents).innerJoin(liveClasses, eq(liveClasses.id, notificationEvents.liveClassId)).where(eq(notificationEvents.id, eventId));
  const room = event?.room;
  const origin = process.env.LIVE_ORIGIN || room?.origin;
  const valid = room && origin && (event.kind === "class_cancelled" ? room.endedAt && !room.startedAt :
    !room.endedAt && !(room.startedAt && event.kind !== "class_started"));
  const families = valid ? await db.select({ id: recipients.id, phone: students.phone, guardian: students.guardianPhone, consent: liveWaConsent.phone })
    .from(recipients).innerJoin(students, eq(students.id, recipients.studentId))
    .innerJoin(liveWaConsent, eq(liveWaConsent.studentId, students.id))
    .where(and(eq(recipients.eventId, eventId), eq(recipients.role, "student"), isNull(recipients.waSentAt),
      inArray(liveWaConsent.phone, phones), liveAudience(room.batchId))) : [];
  const eligible = families.filter(f => (normalizePhone(f.guardian) ?? normalizePhone(f.phone)) === f.consent);
  const skipped = phones.filter(phone => !eligible.some(f => f.consent === phone));
  if (skipped.length) await db.update(liveWa).set({ status: "skipped" }).where(and(where, inArray(liveWa.phone, skipped)));
  if (!eligible.length) return [];
  const claims = await db.update(liveWa).set({ status: "sending", attempts: sql`${liveWa.attempts} + 1` }).where(where).returning();
  const fields = [event.title, event.body, new URL("/classes/" + room.id, origin).href];
  const results = await Promise.all(claims.map(async ({ phone, attempts }) => {
    const result = await sendTemplate(phone, fields);
    const retry = typeof result === "number" || result === "retry";
    const status = retry ? attempts >= 3 ? "failed" : "retry" : result;
    return { phone, status, delay: typeof result === "number" ? result : 0 };
  }));
  await db.transaction(async tx => {
    for (const status of new Set(results.map(r => r.status))) {
      const group = results.filter(r => r.status === status).map(r => r.phone);
      await tx.update(liveWa).set({ status }).where(and(eq(liveWa.eventId, eventId), inArray(liveWa.phone, group)));
      const ids = eligible.filter(f => group.includes(f.consent)).map(f => f.id);
      if (status === "accepted") await tx.update(recipients).set({ waSentAt: new Date(), waSentByName: "WhatsApp Cloud" })
        .where(inArray(recipients.id, ids));
    }
  });
  return results;
}

registerJob("live_whatsapp", async (db, job, ctx) => {
  if (!whatsappEnabled()) return { again: 300 };
  const eventId = String(job.payload.eventId);
  // The previous worker lost its lease after claiming these. Ask staff to check before resending.
  await db.update(liveWa).set({ status: "unknown" }).where(and(eq(liveWa.eventId, eventId), eq(liveWa.status, "sending")));
  const rows = await db.select({ phone: liveWa.phone }).from(liveWa).where(and(eq(liveWa.eventId, eventId), inArray(liveWa.status, ["queued", "retry"])))
    .orderBy(liveWa.attempts, liveWa.phone).limit(500);
  let retry = false;
  for (let i = 0; i < rows.length; i += 5) {
    if (Date.now() >= ctx.deadline) return { again: 1 };
    const results = await deliver(db, eventId, rows.slice(i, i + 5).map(r => r.phone));
    const delay = Math.max(0, ...results.map(r => r.delay));
    if (delay) return { again: delay };
    if (results.some(r => r.status === "retry")) retry = true;
  }
  if (retry || rows.length === 500) return { again: retry ? 15 : 1 };
});
