import { z } from "zod";

export const tools = ["pen", "eraser", "line", "rectangle", "circle", "text", "page", "undo", "grid", "plain", "clear", "laser"] as const;
export const inks = ["#1a1a1d", "#c62828", "#17693d", "#19498e"] as const;
export const stroke = z.object({
  tool: z.enum(tools), page: z.int().min(1).max(100), ink: z.enum(inks),
  points: z.array(z.int().min(0).max(1200)).min(2).max(4000).refine(p => p.length % 2 === 0),
  text: z.string().max(150).optional(),
});
export type Stroke = z.infer<typeof stroke>;
export type BoardMark = Stroke & { author: string };
export const replaySize = 150;
export function appendMarks(previous: BoardMark[], added: BoardMark[]) {
  let marks = [...previous];
  for (const mark of added) {
    if (mark.tool === "clear") {
      const paper = marks.findLast(m => m.page === mark.page && (m.tool === "plain" || m.tool === "grid"));
      marks = marks.filter(m => m.page !== mark.page || m === paper);
    }
    marks.push(mark);
  }
  return marks;
}
export function boardPage(marks: BoardMark[]) {
  const page = marks.at(-1)?.page ?? 1;
  let grid = false;
  const items: BoardMark[] = [];
  for (const mark of marks) {
    if (mark.page !== page || mark.tool === "page") continue;
    if (mark.tool === "grid" || mark.tool === "plain") grid = mark.tool === "grid";
    else if (mark.tool === "clear") items.length = 0;
    else if (mark.tool === "undo") {
      const i = items.findLastIndex(m => m.author === mark.author);
      if (i >= 0) items.splice(i, 1);
    } else items.push(mark);
  }
  return { page, grid, items };
}
export const choices = ["A", "B", "C", "D"] as const;
const id = z.string().uuid();
const line = z.string().trim().min(1).max(360);
export const command = z.discriminatedUnion("type", [
  z.object({ type: z.literal("sync"), after: z.int().nonnegative(), heartbeat: z.boolean(), version: z.string().max(160).optional() }),
  z.object({ type: z.literal("recreate") }),
  z.object({ type: z.literal("start"), confirmed: z.boolean().optional() }),
  z.object({ type: z.literal("end"), recording: z.string().trim().max(1500) }),
  z.object({ type: z.literal("recording"), recording: z.string().trim().min(1).max(1500) }),
  z.object({ type: z.literal("confirm"), present: z.array(id).max(5000) }),
  z.object({ type: z.literal("chat"), kind: z.enum(["chat", "doubt", "hand"]), text: line, clientId: id.optional() }),
  z.object({ type: z.literal("answer"), id: z.int().positive() }),
  z.object({ type: z.literal("mute"), userId: id, muted: z.boolean() }),
  z.object({ type: z.literal("clear") }),
  z.object({ type: z.literal("poll"), clientId: id.optional(), previous: id.nullable().optional(), question: line, options: z.array(z.string().trim().min(1).max(100)).length(4), correct: z.enum(choices) }),
  z.object({ type: z.literal("closePoll"), pollId: id }),
  z.object({ type: z.literal("vote"), pollId: id, vote: z.enum(choices) }),
  z.object({ type: z.literal("stroke"), stroke, clientId: id.optional() }),
  z.object({ type: z.literal("camera"), on: z.boolean() }),
  z.object({ type: z.literal("watch"), on: z.boolean() }),
  z.object({ type: z.literal("signal"), to: id, camera: id, peer: id, sdp: z.string().max(24000) }),
]);
export type Command = z.infer<typeof command>;
export type PendingCommand = Extract<Command, { type: "chat" | "vote" | "stroke" | "poll" | "closePoll" }>;

/** A replacement vote supersedes a queued vote for the same poll, never a later poll. */
export function queueCommand(queue: PendingCommand[], cmd: PendingCommand) {
  return [...queue.filter(c => cmd.type !== "vote" || c.type !== "vote" || c.pollId !== cmd.pollId), cmd];
}
export type Signal = { camera: string; peer: string; sdp: string };
export type Snapshot = {
  status: "planned" | "live" | "ended";
  people: { id: string; name: string; joined?: boolean; here?: boolean; muted: boolean; peer: string | null; student: boolean }[];
  messages: { id: number; userId: string; name: string; kind: string; text: string; answered: boolean }[];
  poll: { id: string; question: string; options: string[]; correct: string | null; closed: boolean; counts: number[]; vote: string | null } | null;
  camera: string | null;
  updates: { id: number; kind: string; userId: string; body: Stroke | Signal }[];
};
export const indiaTime = (d: Date) => d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });

export const watchUntil = (room: { plannedAt: Date; duration: number }) =>
  +room.plannedAt + (room.duration + 240) * 60000;
