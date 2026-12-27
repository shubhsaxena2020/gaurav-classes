import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { liveClasses, liveWa, liveWaConsent, notificationEvents, notificationRecipients as recipients, students } from "@/db/schema";
import { normalizePhone } from "@/lib/phone";
import { todayIST } from "@/lib/money";
import { members } from "./live-members";
import { enqueue, registerJob } from "./jobs";
import { rowsOf } from "./rows";

export const whatsappEnabled = () => !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_ID && process.env.WHATSAPP_TEMPLATE);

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

async function sendTemplate(phone: string, fields: string[]) {
  const res = await fetch("https://graph.facebook.com/v27.0/" + encodeURIComponent(process.env.WHATSAPP_PHONE_ID!) + "/messages", {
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
  return res.status === 429 || res.status >= 500 || data?.error?.is_transient ? "retry" : "failed";
}

async function deliver(db: DB, eventId: string, phone: string) {
  const where = and(eq(liveWa.eventId, eventId), eq(liveWa.phone, phone));
  const [event] = await db.select({ title: notificationEvents.title, body: notificationEvents.body, kind: notificationEvents.kind, room: liveClasses })
    .from(notificationEvents).innerJoin(liveClasses, eq(liveClasses.id, notificationEvents.liveClassId)).where(eq(notificationEvents.id, eventId));
  const room = event?.room;
  const valid = room?.origin && !room.endedAt && !(room.startedAt && event.kind === "class_planned");
  const families = valid ? await db.select({ id: recipients.id, phone: students.phone, guardian: students.guardianPhone })
    .from(recipients).innerJoin(students, eq(students.id, recipients.studentId))
    .innerJoin(liveWaConsent, eq(liveWaConsent.studentId, students.id))
    .where(and(eq(recipients.eventId, eventId), eq(recipients.role, "student"), isNull(recipients.waSentAt),
      eq(liveWaConsent.phone, phone), liveAudience(room.batchId))) : [];
  const ids = families.filter(f => (normalizePhone(f.guardian) ?? normalizePhone(f.phone)) === phone).map(f => f.id);
  if (!ids.length) {
    await db.update(liveWa).set({ status: "skipped" }).where(where);
    return;
  }
  const [claim] = await db.update(liveWa).set({ status: "sending", attempts: sql`${liveWa.attempts} + 1` })
    .where(and(where, inArray(liveWa.status, ["queued", "retry"]))).returning();
  if (!claim) return;
  const result = await sendTemplate(phone, [event.title, event.body, room.origin + "/classes/" + room.id]);
  const status = result === "retry" && claim.attempts >= 3 ? "failed" : result;
  await db.transaction(async tx => {
    await tx.update(liveWa).set({ status }).where(where);
    if (status === "accepted") await tx.update(recipients).set({ waSentAt: new Date(), waSentByName: "WhatsApp Cloud" })
      .where(inArray(recipients.id, ids));
  });
  return status;
}

registerJob("live_whatsapp", async (db, job, ctx) => {
  if (!whatsappEnabled()) return { again: 300 };
  const eventId = String(job.payload.eventId);
  // The previous worker lost its lease after claiming these. Ask staff to check before resending.
  await db.update(liveWa).set({ status: "unknown" }).where(and(eq(liveWa.eventId, eventId), eq(liveWa.status, "sending")));
  const rows = await db.select().from(liveWa).where(and(eq(liveWa.eventId, eventId), inArray(liveWa.status, ["queued", "retry"])))
    .orderBy(liveWa.attempts, liveWa.phone).limit(40);
  let retry = false;
  for (const row of rows) {
    if (Date.now() >= ctx.deadline) return { again: 1 };
    const status = await deliver(db, eventId, row.phone);
    if (status === "retry") retry = true;
    await new Promise(done => setTimeout(done, 250));
  }
  if (retry || rows.length === 40) return { again: retry ? 15 : 1 };
});
