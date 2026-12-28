import { choice } from "../optional";
import { z } from "zod";
import { Ask, action, batch, change, day, need, pick, text } from "./base";
import { parseIstLocal, todayIST } from "@/lib/money";
import { indiaTime } from "@/lib/live";
import { createRoom, listRooms, roomFor } from "@/server/live-classes";
import { editLiveRoom, resendClassLink, ownsBroadcast, joiningDetails, noticeAudience } from "@/server/live-changes";
import { liveOrigin } from "@/server/live-origin";
import { roomCommand } from "@/server/live-room";
import { whatsappEnabled } from "@/server/live-whatsapp";
import { parseYoutubeId } from "@/server/content";

const fields = z.strictObject({
  operation: z.enum(["plan", "move", "cancel", "link", "open", "resend", "end", "publish_replay", "remove_replay"]).describe("Use resend for a fresh batch notice with the classroom link. End also saves a YouTube replay."),
  batch: text.optional(), subject: text.max(100).optional(), room: text.optional().describe("Live class ID or exact title"),
  date: day.optional().describe("India date to plan or move to. Use on for the original class."),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional().describe("24-hour India time"),
  on: day.optional(), provider: choice(["youtube", "meet", "zoom", "board"]),
  link: text.optional().describe("Only a joining or recording URL pasted by the user. Never request a stream key or token."),
});
export const live = [action("live_class", "Manage a live class or replay", "live.host", fields, async (ctx, v) => {
    const op = v.operation;
    if (v.link && ctx.userText && ![ctx.userText, ...ctx.recentUserText ?? []].some(message =>
      message.split(/\s+/).some(word => word.replace(/^[("'<]+|[.,;!?")'>]+$/g, "") === v.link)))
      throw new Ask("Paste the joining or recording link in your message.");
    const b = v.batch ? await batch(ctx, v.batch) : undefined;
    let planning = op === "plan";
    const rows = planning ? [] : (await listRooms(ctx.db, ctx.scope, false, true)).filter(r =>
      (!b || r.batchId === b.id) && (ctx.scope.role !== "teacher" || r.hostId === ctx.scope.userId) &&
      (!v.on || todayIST(r.plannedAt) === v.on) && (op === "end" ? r.startedAt && !r.endedAt :
        op === "resend" ? !r.endedAt : op.endsWith("replay") ? r.startedAt && r.endedAt : !r.startedAt && !r.endedAt));
    const label = (r: typeof rows[number]) => r.title + " · " + r.batch + " · " + todayIST(r.plannedAt) + " " + indiaTime(r.plannedAt);
    const key = v.room || v.subject;
    if (op === "open" && b && !v.room && !v.on && !rows.length) planning = true;
    const now = planning && !v.time && (!v.date || v.date === todayIST(ctx.now));
    if (!planning && !key && rows.length !== 1) throw new Ask(rows.length ? "Which live class?" : "No matching live class. Check the batch and date.", rows.slice(0, 6).map(label));
    const target = planning ? undefined : key ? pick(rows, key, r => rows.some(x => x.title === key) ? r.title : label(r), "live class") : rows[0];
    const room = target && await roomFor(ctx.db, ctx.scope, target.id);
    const batchId = need(b?.id ?? room?.batchId, "Which batch should get the live class?");
    const name = b?.name ?? target!.batch;
    const title = room?.title ?? v.subject ?? name + " live class";
    const provider = v.provider ?? (v.link?.includes("meet.google.com/") ? "meet" : v.link?.includes("zoom.") ? "zoom" : now && !v.link ? "board" : "youtube");
    const when = (v.date ?? todayIST(room?.plannedAt ?? ctx.now)) + "T" + (v.time ?? "");
    const at = parseIstLocal(when);
    if (((planning && !now) || op === "move") && (!at || at <= ctx.now)) throw new Ask("What future date and time in India should I use?");
    if (op === "move" && room?.occurrenceId) throw new Ask("This class follows a timetable lesson. Move that lesson on the timetable.");
    if (planning && provider === "zoom" && !v.link) throw new Ask("Paste your Zoom joining link.");
    if (provider === "board" && (v.link || op === "link")) throw new Ask("Choose YouTube, Meet or Zoom for this link.");
    const joining = provider !== "board" && ( (planning && v.link) || op === "link") ? joiningDetails(provider, need(v.link, "Paste your joining link.")) : undefined;
    if (op === "open" && room && room.source !== "board" && !room?.link) throw new Ask("Add a joining link before opening the class.");
    const recording = op === "publish_replay" ? v.link || (room?.source === "youtube" && room.link) : undefined;
    if (op === "publish_replay" && (!recording || (!parseYoutubeId(recording) && !/^https:\/\/[^\s]+$/i.test(recording)))) throw new Ask("Paste the recording link.");
    if (op === "publish_replay" && room?.recording) throw new Ask("The replay is already in Study material.");
    if (op === "remove_replay" && !room?.recording) throw new Ask("There is no replay to remove.");
    if (op === "resend" && room?.source !== "board" && !room?.link) throw new Ask("Add a joining link before sending it again.");
    const notify = ["plan", "move", "cancel", "open", "resend"].includes(op);
    const audience = notify ? await noticeAudience(ctx.db, ctx.scope, batchId) : null;
    const delivery = audience ? audience.count + " students of " + name + " see a notice. " +
      (op === "open" || now || room?.startedAt ? "" : "Linked parents also get a notice. ") +
      (whatsappEnabled() ? "WhatsApp: " + audience.phones + " numbers with consent." : "WhatsApp is not set up.") : "No new notice or WhatsApp message.";
    const service = provider === "board" ? "In-app board" : provider === "meet" ? "Google Meet" : provider === "zoom" ? "Zoom" : "YouTube";
    const actionText = now ? "Open now for " + name + " · " + service : {
      plan: "Plan " + service + " for " + when.replace("T", " ") + " IST" + (provider === "board" ? "" : joining ? " with your link" : provider === "youtube" ? " and create an unlisted stream" : " and create a link"),
      move: "Move to " + when.replace("T", " ") + " IST", cancel: "Cancel this live class",
      link: "Use your " + service + " link", open: "Open now", resend: "Send the classroom link again", end: "End now" + (room?.source === "youtube" ? " and publish the replay" : ""),
      publish_replay: "Publish replay in Study material", remove_replay: "Remove replay from Study material",
    }[op];
    const owned = room?.managed && (op === "move" || op === "cancel") && await ownsBroadcast(ctx.db, room);
    const note = owned ? (op === "move" ? " Move the YouTube broadcast too." : " Delete the YouTube broadcast too.") :
      room?.managed && ["move", "cancel", "link"].includes(op) ? " This changes the dashboard only. Check YouTube Studio separately." : "";
    const state = { batchId, room: room?.id, started: room?.startedAt?.toISOString(), ended: room?.endedAt?.toISOString(),
      link: room?.link, replay: room?.recording, managed: room?.managed, audience: audience?.recipients };
    const google = owned ? op : planning && !joining && provider !== "board" ? now ? "open" : "setup" : op === "end" && room?.managed ? "stop" : undefined;
    return change(name + " · " + title, target ? label(target) : "New class", actionText + ". " + delivery + note, state, async db => {
      if (!room) return createRoom(db, ctx.scope, { batchId, title, time: now ? "" : when, link: v.link,
        source: provider === "meet" || provider === "zoom" ? "meeting" : provider, provider: provider === "meet" || provider === "zoom" ? provider : undefined },
        await liveOrigin().catch(() => ""), !joining && provider !== "board");
      if (op === "resend") await resendClassLink(db, ctx.scope, room);
      if (op === "move") await editLiveRoom(db, ctx.scope, room.id, { op, at: at! });
      if (op === "cancel" || op === "remove_replay") await editLiveRoom(db, ctx.scope, room.id, { op });
      if (op === "link") await editLiveRoom(db, ctx.scope, room.id, { op, details: joining! });
      if (op === "open") await roomCommand(db, ctx.scope, room.id, { type: "start", confirmed: true });
      if (op === "end") await roomCommand(db, ctx.scope, room.id, { type: "end", recording: "" }, true);
      if (op === "publish_replay") await roomCommand(db, ctx.scope, room.id, { type: "recording", recording: String(recording) });
      return room.id;
    }, id => {
      const link = { href: "/classes/" + id, label: "Open the class", google };
      return { link, undo: planning && !now ? { action: "live_class", values: { operation: "cancel", room: id } } : undefined };
    });
  })];
