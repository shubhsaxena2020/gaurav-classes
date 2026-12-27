import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { enrolments, expenses, offlineMarks, questions } from "@/db/schema";
import { audit } from "@/lib/audit";
import { formatINR, todayIST } from "@/lib/money";
import { assertTestWindow, createTest, setTestPublished } from "../../../tests";
import { action, Ask, batch, branch, change, day, money, student, text } from "./base";

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe("HH:MM in India");
export const registers = [
  action("add_expense", "Record a centre expense", "fees.manage", z.strictObject({
    branch: text.optional(), purpose: text, amount: money.positive().max(20000000), date: day.optional(),
  }), async (c, v) => {
    const b = await branch(c, v.branch);
    const spentOn = v.date ?? todayIST(c.now), amountPaise = Math.round(v.amount * 100);
    if (spentOn > todayIST(c.now)) throw new Ask("When was the money spent? Choose today or an earlier date.");
    return change(b.name, "No entry", v.purpose + " · " + formatINR(amountPaise) + " on " + spentOn, b.id, async db => {
      const [row] = await db.insert(expenses).values({ branchId: b.id, recordedBy: c.scope.userId, purpose: v.purpose, spentOn, amountPaise }).returning();
      await audit(db, { ...c.scope, branchId: b.id, action: "expense.create", entity: "expense", entityId: row.id, details: { amountPaise }, ip: c.ip });
    });
  }),
  action("enter_marks", "Enter marks for an offline test", "tests.manage", z.strictObject({
    student: text, batch: text, test: text, date: day.optional(),
    score: z.number().min(0).multipleOf(0.01), maximum: z.number().positive().max(100000).multipleOf(0.01),
  }), async (c, v) => {
    const b = await batch(c, v.batch), s = await student(c, v.student, b.id);
    const takenOn = v.date ?? todayIST(c.now);
    if (v.score > v.maximum || takenOn > todayIST(c.now)) throw new Ask("Check the marks, maximum and test date.");
    const [member] = await c.db.select().from(enrolments).where(and(eq(enrolments.batchId, b.id), eq(enrolments.studentId, s.id), eq(enrolments.status, "active")));
    if (!member || member.joinedOn > takenOn) throw new Ask("Choose a student enrolled in that batch on the test date.");
    const key = { batchId: b.id, studentId: s.id, test: v.test, takenOn };
    const m = offlineMarks;
    const [old] = await c.db.select().from(m).where(and(eq(m.batchId,b.id), eq(m.studentId,s.id), eq(m.test,v.test), eq(m.takenOn,takenOn)));
    const marks = { score: Math.round(v.score * 100), maximum: Math.round(v.maximum * 100), recordedBy: c.scope.userId };
    return change([s.name,b.name,v.test,takenOn].join(" · "), old ? old.score/100 + "/" + old.maximum/100 : "No marks",
      v.score + "/" + v.maximum, [key, old], async db => {
        const [row] = old ? await db.update(m).set(marks).where(eq(m.id,old.id)).returning() : await db.insert(m).values({...key,...marks}).returning();
        await audit(db, { ...c.scope, branchId: b.branchId, action: "marks.save", entity: "offline_marks", entityId: row.id, ip: c.ip });
      });
  }),
  action("make_test", "Make a test from existing bank questions and optionally publish it", "tests.manage", z.strictObject({
    batch: text, title: text.min(3).max(160), date: day, start: time, end: time,
    durationMin: z.number().int().positive(), count: z.number().int().min(1).max(50), chapter: text.optional(), publish: z.boolean().default(false),
  }), async (c, v) => {
    const b = await batch(c,v.batch);
    const startsAt = new Date(v.date+"T"+v.start+":00+05:30"), endsAt = new Date(v.date+"T"+v.end+":00+05:30");
    assertTestWindow(startsAt,endsAt,v.durationMin);
    if (endsAt <= c.now) throw new Ask("Choose a test window that has not ended.");
    const bank = await c.db.select().from(questions).where(and(eq(questions.branchId,b.branchId),isNull(questions.deletedAt),
      v.chapter ? eq(questions.chapter,v.chapter) : undefined)).orderBy(asc(questions.id)).limit(v.count);
    if (bank.length !== v.count) throw new Ask("There are too few matching bank questions. Choose fewer questions or another chapter.");
    const input = { batchId:b.id,title:v.title,startsAt,endsAt,durationMin:v.durationMin,marks:100,negative:0,picks:bank.map(q=>({questionId:q.id})) };
    return change(b.name, "No test", [v.title, v.publish ? "Published" : "Draft", v.date, v.start+"–"+v.end, v.durationMin+" minutes",
      v.count+" bank questions, 1 mark each, no negative marks", ...bank.map(q=>q.body.slice(0,100))].join(" · "), [input,bank], async db => {
        const test = await createTest(db,c.scope,input,c.ip);
        if (v.publish) await setTestPublished(db,c.scope,test.id,true,c.ip);
        return test.id;
      }, id => ({ link:{ href:"/tests/"+id,label:"Open test" }, undo:{action:"remove_test",values:{test:id}} }));
  }),
];
