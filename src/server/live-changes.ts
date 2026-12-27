import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { DB } from "@/db";
import { aiPendingActions, auditLog, chapters, contentItems, jobs, liveClasses, liveWa, liveWaConsent, notificationEvents, students } from "@/db/schema";
import { AuthzError, UserError } from "@/lib/errors";
import { parseMeeting } from "@/lib/meeting";
import { can } from "@/lib/permissions";
import { normalizePhone } from "@/lib/phone";
import { workableBatch } from "./access";
import { parseYoutubeId, removeItem } from "./content";
import { enqueue } from "./jobs";
import { classNotice, logRoom, roomFor, type Room } from "./live-classes";
import { makeMeet } from "./live-google";
import { stopBroadcast, stopWarning } from "./live-room";
import { liveAudience, whatsappEnabled } from "./live-whatsapp";
import { discardBroadcast, prepareBroadcast } from "./live-youtube";
import type { Scope } from "./scope";

export async function noticeAudience(db: DB, s: Scope, batchId: string) {
  if (!can(s.role, "live.host") || !(await workableBatch(db, s, batchId))?.active) throw new AuthzError();
  const rows = await db.select({ id: students.id, phone: students.phone, guardian: students.guardianPhone, consent: liveWaConsent.phone })
    .from(students).leftJoin(liveWaConsent, eq(liveWaConsent.studentId, students.id))
    .where(liveAudience(batchId)).orderBy(students.id);
  const recipients = rows.map(r => [r.id, whatsappEnabled() && r.consent === (normalizePhone(r.guardian) ?? normalizePhone(r.phone)) ? r.consent : null]);
  return { recipients, count: rows.length, phones: new Set(recipients.map(r => r[1]).filter(Boolean)).size };
}

export function joiningDetails(provider: "meet" | "zoom" | "youtube", link: string) {
  const meeting = provider === "youtube" ? null : parseMeeting(link, provider);
  const video = provider === "youtube" && parseYoutubeId(link);
  if (!meeting && !video) throw new UserError("Paste a valid joining link for the selected service.");
  return { source: meeting ? "meeting" as const : "youtube" as const, link: meeting?.url ?? String(video),
    meetingId: meeting?.meetingId ?? "", passcode: meeting?.passcode ?? "", managed: false, reusable: false };
}

type Edit = { op: "move"; at: Date } | { op: "cancel" | "remove_replay" } | { op: "link"; details: ReturnType<typeof joiningDetails> };
export async function editLiveRoom(db: DB, s: Scope, id: string, edit: Edit) {
  if (!can(s.role, "live.host")) throw new AuthzError();
  await db.transaction(async raw => {
    const tx = raw as unknown as DB;
    const r = await roomFor(tx, s, id, true);
    if (s.role === "teacher" && s.userId !== r.hostId) throw new AuthzError();
    const where = eq(liveClasses.id, id);
    if (edit.op === "remove_replay") {
      if (!r.endedAt || !r.recording) throw new UserError("There is no replay to remove.");
      const [record] = await tx.select({ details: auditLog.details }).from(auditLog)
        .where(and(eq(auditLog.entityId, id), eq(auditLog.action, "live.recording_item"))).orderBy(desc(auditLog.createdAt)).limit(1);
      const ref = parseYoutubeId(r.recording) ?? new URL(r.recording).href;
      const savedId = (record?.details as { itemId?: string })?.itemId;
      const items = await tx.select({ id: contentItems.id }).from(contentItems).innerJoin(chapters, eq(chapters.id, contentItems.chapterId))
        .where(and(eq(contentItems.batchId, r.batchId), eq(contentItems.storageRef, ref), isNull(contentItems.deletedAt),
          savedId ? eq(contentItems.id, savedId) : and(eq(chapters.title, "Live recordings"), eq(contentItems.title, r.title)))).limit(2);
      if (items.length > 1) throw new UserError("Several recordings match. Check Study material first.");
      if (items.length) await removeItem(tx, s, items[0].id);
      await tx.update(liveClasses).set({ recording: "" }).where(where);
    } else {
      if (r.startedAt || r.endedAt) throw new UserError("Choose a class that has not started.");
      if (edit.op === "link") {
        await tx.update(liveClasses).set(edit.details).where(where);
      } else {
        if (edit.op === "move" && (r.occurrenceId || edit.at <= new Date())) throw new UserError("Choose a future time for a standalone live class. Move linked lessons on the timetable.");
        const notices = await tx.select({ id: notificationEvents.id }).from(notificationEvents).where(eq(notificationEvents.liveClassId, id));
        if (notices.length) await tx.update(liveWa).set({ status: "skipped" }).where(and(
          inArray(liveWa.eventId, notices.map(n => n.id)), inArray(liveWa.status, ["queued", "retry"])));
        const moved = edit.op === "move";
        // Retain the old time in history. Only the latest move owns the room's unique move notice.
        if (moved) await tx.update(notificationEvents).set({ liveClassId: null }).where(and(eq(notificationEvents.liveClassId, id), eq(notificationEvents.kind, "class_moved")));
        const [updated] = await tx.update(liveClasses).set(moved ? { plannedAt: edit.at, checkAfter: null } :
          { endedAt: new Date(), occurrenceId: null, reusable: false }).where(where).returning();
        if (moved && r.managed) await tx.update(jobs).set({ runAfter: new Date(+edit.at - 1800000) })
          .where(and(eq(jobs.key, "youtube:" + id), eq(jobs.status, "queued")));
        await classNotice(tx, s, updated, moved ? "class_moved" : "class_cancelled");
      }
    }
    await logRoom(tx, s, r, edit.op);
  });
}

async function connectRoom(db: DB, s: Scope, room: Room) {
  if (room.hostId !== s.userId || room.startedAt || room.endedAt || room.link) throw new AuthzError();
  const yt = room.source === "youtube";
  const broadcast = yt ? await prepareBroadcast(db, s.userId, room.title, room.plannedAt, null) : null;
  const details = broadcast ? { link: broadcast.id, managed: true } : joiningDetails("meet", await makeMeet(db, s.userId));
  try {
    await db.transaction(async raw => {
      const tx = raw as unknown as DB;
      const [saved] = await tx.update(liveClasses).set(details).where(and(eq(liveClasses.id, room.id), eq(liveClasses.link, ""),
        eq(liveClasses.hostId, s.userId), eq(liveClasses.plannedAt, room.plannedAt), isNull(liveClasses.endedAt))).returning({ id: liveClasses.id });
      if (!saved) throw new UserError("The class changed.");
      if (broadcast) await enqueue(tx, { kind: "youtube", key: "youtube:" + room.id, payload: { id: room.id }, runAfter: new Date(+room.plannedAt - 1800000) });
    });
  } catch (error) {
    if (broadcast) {
      const [saved] = await db.select({ link: liveClasses.link }).from(liveClasses).where(eq(liveClasses.id, room.id));
      if (saved?.link === broadcast.id) return;
      await discardBroadcast(db, s.userId, broadcast.id);
    }
    throw error;
  }
}

// Called only by the confirmation endpoint, after the catalogue transaction has committed.
export async function finishLiveAction(db: DB, s: Scope, result: { message: string; link?: { href: string; label: string } }, actionId?: string) {
  const link = result.link;
  if (!link || !("google" in link) || !link.google || !can(s.role, "live.host")) return;
  const stop = link.google === "stop";
  const fallback = stop ? stopWarning : "Class saved. Google could not create a link. Paste your joining link here and ask to add it to the class.";
  try {
    const room = await roomFor(db, s, link.href.slice("/classes/".length));
    if (stop) {
      if (!room.managed || !room.endedAt) throw new AuthzError();
      result.message = await stopBroadcast(db, s, room) || "Class ended. The replay will appear when YouTube finishes processing it.";
    } else {
      await connectRoom(db, s, room);
      result.message = "Class planned. Open the class to check the joining details.";
    }
  } catch { result.message = fallback; }
  result.link = { href: link.href, label: link.label };
  // Keep the recovery instruction on a repeated confirmation without calling Google again.
  if (actionId) await db.update(aiPendingActions).set({ result }).where(and(eq(aiPendingActions.id, actionId),
    eq(aiPendingActions.userId, s.userId), eq(aiPendingActions.status, "confirmed"))).catch(() => {});
}
