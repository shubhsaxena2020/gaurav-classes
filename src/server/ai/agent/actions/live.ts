import { z } from "zod";
import { Ask, action, batch, change, day, need, pick, text } from "./base";
import { parseIstLocal, todayIST } from "@/lib/money";
import { indiaTime } from "@/lib/live";
import { createRoom, listRooms, roomFor } from "@/server/live-classes";
import { editLiveRoom, joiningDetails, noticeAudience } from "@/server/live-changes";
import { liveOrigin } from "@/server/live-origin";
import { roomCommand } from "@/server/live-room";
import { whatsappEnabled } from "@/server/live-whatsapp";
import { parseYoutubeId } from "@/server/content";

const fields = z.strictObject({
  operation: z.enum(["plan", "move", "cancel", "link", "open", "end", "publish_replay", "remove_replay"]),
  batch: text.optional(), subject: text.max(100).optional(), room: text.optional().describe("Live class ID or exact title"),
  date: day.optional().describe("India date to plan or move to. Use on for the original class."),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional().describe("24-hour India time"),
  on: day.optional(), provider: z.enum(["youtube", "meet", "zoom"]).optional(),
  link: text.optional().describe("Only a joining or recording URL pasted by the user. Never request a stream key or token."),
});
const intent = {
  plan: /\b(plan|schedule|start|set up|create|make)\b/i, move: /\b(move|change|reschedule|shift|make it|instead)\b/i,
  cancel: /\bcancel\b/i, link: /\b(use|add|set|paste|replace|change|attach)\b/i, open: /\b(open|go live|going live|start)\b/i,
  end: /\b(end|stop|finish|close)\b/i, publish_replay: /\b(publish|put|add|share|post|save)\b/i, remove_replay: /\b(remove|delete|unpublish|hide)\b/i,
};

export const live = [action("live_class", "Manage a live class or replay", "live.host",
  /\b(live|youtube|meet|zoom|recording|replay|make it|instead|stream|joining link)\b/i, fields, async (ctx, v) => {
    const op = v.operation;
    if (ctx.userText && (!intent[op].test(ctx.userText) || (op === "plan" && !/\b(live|youtube|meet|zoom|stream)\b/i.test(ctx.userText))))
      throw new Ask("What change would you like to make to the live class?");
    if (v.link && ctx.userText && !ctx.userText.includes(v.link)) throw new Ask("Paste the joining or recording link in your message.");
    const b = v.batch ? await batch(ctx, v.batch) : undefined;
    const planning = op === "plan";
    const rows = planning ? [] : (await listRooms(ctx.db, ctx.scope, false, true)).filter(r =>
      (!b || r.batchId === b.id) && (ctx.scope.role !== "teacher" || r.hostId === ctx.scope.userId) &&
      (!v.on || todayIST(r.plannedAt) === v.on) && (op === "end" ? r.startedAt && !r.endedAt :
        op.endsWith("replay") ? r.startedAt && r.endedAt : !r.startedAt && !r.endedAt));
    const label = (r: typeof rows[number]) => r.title + " · " + r.batch + " · " + todayIST(r.plannedAt) + " " + indiaTime(r.plannedAt);
    const key = v.room || v.subject;
    if (!planning && !key && rows.length !== 1) throw new Ask(rows.length ? "Which live class?" : "No matching live class. Check the batch and date.", rows.slice(0, 6).map(label));
    const target = planning ? undefined : key ? pick(rows, key, r => rows.some(x => x.title === key) ? r.title : label(r), "live class") : rows[0];
    const room = target && await roomFor(ctx.db, ctx.scope, target.id);
    const batchId = need(b?.id ?? room?.batchId, "Which batch should get the live class?");
    const name = b?.name ?? target!.batch;
    const title = room?.title ?? need(v.subject, "What is the subject?");
    const provider = v.provider ?? (v.link?.includes("meet.google.com/") ? "meet" : v.link?.includes("zoom.") ? "zoom" : "youtube");
    const when = (v.date ?? todayIST(room?.plannedAt ?? ctx.now)) + "T" + (v.time ?? "");
    const at = parseIstLocal(when);
    if ((planning || op === "move") && (!at || at <= ctx.now)) throw new Ask("What future date and time in India should I use?");
    if (op === "move" && room?.occurrenceId) throw new Ask("This class follows a timetable lesson. Move that lesson on the timetable.");
    if (planning && provider === "zoom" && !v.link) throw new Ask("Paste your Zoom joining link.");
    const joining = (planning && v.link) || op === "link" ? joiningDetails(provider, need(v.link, "Paste your joining link.")) : undefined;
    if (op === "open" && room?.source !== "board" && !room?.link) throw new Ask("Add a joining link before opening the class.");
    const recording = op === "publish_replay" ? v.link || (room?.source === "youtube" && room.link) : undefined;
    if (op === "publish_replay" && (!recording || (!parseYoutubeId(recording) && !/^https:\/\/[^\s]+$/i.test(recording)))) throw new Ask("Paste the recording link.");
    if (op === "publish_replay" && room?.recording) throw new Ask("The replay is already in Study material.");
    if (op === "remove_replay" && !room?.recording) throw new Ask("There is no replay to remove.");
    const notify = ["plan", "move", "cancel", "open"].includes(op);
    const audience = notify ? await noticeAudience(ctx.db, ctx.scope, batchId) : null;
    const delivery = audience ? audience.count + " students of " + name + " see a notice. " +
      (op === "open" ? "" : "Linked parents also get a notice. ") +
      (whatsappEnabled() ? "WhatsApp: " + audience.phones + " numbers with consent." : "WhatsApp is not set up.") : "No new notice or WhatsApp message.";
    const service = provider === "meet" ? "Google Meet" : provider === "zoom" ? "Zoom" : "YouTube";
    const actionText = {
      plan: "Plan " + service + " for " + when.replace("T", " ") + " IST" + (joining ? " with your link" : provider === "youtube" ? " and create an unlisted stream" : " and create a link"),
      move: "Move to " + when.replace("T", " ") + " IST", cancel: "Cancel this live class",
      link: "Use your " + service + " link", open: "Open now", end: "End now" + (room?.source === "youtube" ? " and publish the replay" : ""),
      publish_replay: "Publish replay in Study material", remove_replay: "Remove replay from Study material",
    }[op];
    const note = room?.managed && ["move", "cancel", "link"].includes(op) ? " Update YouTube Studio separately." : "";
    const state = { batchId, room: room?.id, started: room?.startedAt?.toISOString(), ended: room?.endedAt?.toISOString(),
      link: room?.link, replay: room?.recording, managed: room?.managed, audience: audience?.recipients };
    const google = planning && !joining ? "setup" : op === "end" && room?.managed ? "stop" : undefined;
    return change(name + " · " + title, target ? label(target) : "New class", actionText + ". " + delivery + note, state, async db => {
      if (!room) return createRoom(db, ctx.scope, { batchId, title, time: when, link: v.link,
        source: provider === "youtube" ? "youtube" : "meeting", provider: provider === "youtube" ? undefined : provider },
        await liveOrigin().catch(() => ""), !joining);
      if (op === "move") await editLiveRoom(db, ctx.scope, room.id, { op, at: at! });
      if (op === "cancel" || op === "remove_replay") await editLiveRoom(db, ctx.scope, room.id, { op });
      if (op === "link") await editLiveRoom(db, ctx.scope, room.id, { op, details: joining! });
      if (op === "open") await roomCommand(db, ctx.scope, room.id, { type: "start", confirmed: true });
      if (op === "end") await roomCommand(db, ctx.scope, room.id, { type: "end", recording: "" }, true);
      if (op === "publish_replay") await roomCommand(db, ctx.scope, room.id, { type: "recording", recording: String(recording) });
      return room.id;
    }, id => {
      const link = { href: "/classes/" + id, label: "Open the class", google };
      return { link };
    });
  })];
