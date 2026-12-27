import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { serviceRequests } from "@/db/schema";
import { CERT_TYPES, createCertificateRequest, createLeaveRequest, withdrawRequest } from "../../../requests";
import { familyHomework, setHomeworkDone } from "../../../homework";
import { makePrivate, myNotes, requestShare } from "../../../notes";
import { practiceHistory, startPractice } from "../../../practice";
import { studentTests } from "../../../tests";
import { viewer } from "../datasets/family";
import type { ToolCtx } from "../tools";
import { action, Ask, change, day, describe, pick, text } from "./base";

const requester = ({ scope: s }: ToolCtx) => ({ id: s.userId, name: s.userName, role: s.role });
const withdraw = (r: unknown) => ({ undo: { action: "withdraw_request", values: { id: (r as { id: string }).id } } });
export const family = [
  action(
    "ask_leave",
    "Request leave for the selected student",
    "requests.make",
    /\b(leave|medical absence)\b/i,
    z.strictObject({ from: day, to: day, kind: z.enum(["leave", "medical"]), reason: text }),
    async (c, v) => {
      const s = await viewer(c);
      return change(
        s.name,
        "New request",
        describe(v),
        s,
        (db) => createLeaveRequest(db, requester(c), { ...v, childId: s.studentId }, c.ip),
        withdraw,
      );
    },
  ),
  action(
    "request_document",
    "Request a certificate",
    "requests.make",
    /\b(request|apply|ask|need|issue|get)\b/i,
    z.strictObject({ type: z.enum(["bonafide", "attendance", "fee_paid"]), purpose: text.optional() }),
    async (c, v) => {
      const s = await viewer(c);
      return change(
        s.name,
        "New request",
        [CERT_TYPES[v.type], v.purpose].filter(Boolean).join(" · "),
        s,
        (db) => createCertificateRequest(db, requester(c), { ...v, childId: s.studentId }, c.ip),
        withdraw,
      );
    },
  ),
  action(
    "withdraw_request",
    "Withdraw my pending request",
    "requests.make",
    /\b(withdraw|cancel|undo)\b/i,
    z.strictObject({ id: text }),
    async (c, v) => {
      const s = await viewer(c);
      const rows = await c.db
        .select()
        .from(serviceRequests)
        .where(
          and(eq(serviceRequests.requestedBy, c.scope.userId), eq(serviceRequests.studentId, s.studentId), eq(serviceRequests.status, "pending")),
        );
      const r = pick(rows, v.id, (x) => x.kind + " " + x.subtype + " " + x.reason, "pending request");
      return change(s.name, r.kind + " · " + r.reason, "Withdrawn", r, (db) => withdrawRequest(db, requester(c), r.id, c.ip));
    },
  ),
  action(
    "homework_done",
    "Mark my homework done or pending",
    "homework.view",
    /\b(done|complete|completed|mark|unmark|pending)\b/i,
    z.strictObject({ homework: text, done: z.boolean() }),
    async (c, v) => {
      const s = await viewer(c),
        h = pick(await familyHomework(c.db, s), v.homework, (h) => h.title, "homework");
      if (h.closed) throw new Ask("Submissions are closed. Which open assignment?");
      return change(
        s.name + " · " + h.title,
        h.done ? "Done" : "Pending",
        v.done ? "Done" : "Pending",
        [s, h],
        (db) => setHomeworkDone(db, s, c.scope.role, h.id, v.done),
        () => ({ undo: { action: "homework_done", values: { homework: h.id, done: h.done } } }),
      );
    },
    ["student"],
  ),
  action(
    "share_note",
    "Submit my note for sharing or make it private",
    "study.save",
    /\b(share|submit|private|withdraw)\b/i,
    z.strictObject({ note: text, share: z.boolean() }),
    async (c, v) => {
      const s = await viewer(c),
        n = pick(await myNotes(c.db, s), v.note, (n) => n.title, "note");
      return change(
        s.name + " · " + n.title,
        n.status,
        v.share ? "Submit for teacher review" : "Private",
        [s, n],
        (db) => (v.share ? requestShare : makePrivate)(db, s, n.id, c.ip),
        () => (v.share ? { undo: { action: "share_note", values: { note: n.id, share: false } } } : {}),
      );
    },
  ),
  action(
    "start_practice",
    "Start my practice from a released test",
    "study.save",
    /\b(start|practise|practice|begin)\b/i,
    z.strictObject({ test: text, mistakes: z.boolean().optional() }),
    async (c, v) => {
      const s = await viewer(c);
      const t = pick(
        (await studentTests(c.db, s, c.now)).filter((t) => t.state === "results" && t.attemptId),
        v.test,
        (t) => t.title,
        "released test",
      );
      const h = await practiceHistory(c.db, s, t.id, c.now);
      if (h.active) throw new Ask("You already have a practice in progress. Open it from Tests.");
      return change(
        s.name + " · " + t.title,
        "No active practice",
        (v.mistakes ? h.schedule.due.length : t.questions) + " questions, " + t.durationMin + " minutes",
        [s, t, h.schedule.due],
        (db) => startPractice(db, s, t.id, c.now, v.mistakes),
        (id) => ({ link: { href: "/learn/tests/" + t.id + "?attempt=" + id, label: "Open practice" } }),
      );
    },
  ),
];
