import { and, eq, gte, isNull, lte } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, homework } from "@/db/schema";
import { addDays, formatDate, todayIST } from "@/lib/money";
import { registerJob } from "./jobs";
import { notifyHomeworkReminder } from "./notifications";

/**
 * Due-date reminders (R6). Once per homework, on the daily tick, every homework due today or tomorrow (IST) that is still open gets one notification for the
 * students of its batch who have not marked it done, and their parents. The reminder is claimed with a conditional UPDATE (`reminded_at is null`), so two
 * drains, a retry or a second call on the same day send nothing twice. A homework that is already closed (locked by hand, or locked after its due date) gets none.
 */
export async function sendHomeworkReminders(db: DB, now = new Date()): Promise<{ reminded: number }> {
  const today = todayIST(now);
  const due = await db
    .select({ h: homework, batchName: batches.name })
    .from(homework)
    .innerJoin(batches, eq(batches.id, homework.batchId))
    .where(and(isNull(homework.deletedAt), isNull(homework.remindedAt), isNull(homework.lockedAt), gte(homework.dueOn, today), lte(homework.dueOn, addDays(today, 1))))
    .limit(200);
  let reminded = 0;
  for (const { h, batchName } of due) {
    await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as DB;
      const claimed = await tx.update(homework).set({ remindedAt: now }).where(and(eq(homework.id, h.id), isNull(homework.remindedAt))).returning({ id: homework.id });
      if (!claimed.length) return;
      const when = h.dueOn === today ? "today" : "tomorrow";
      await notifyHomeworkReminder(tx, { userId: h.createdBy, userName: h.createdByName || "Homework reminder" }, {
        homeworkId: h.id,
        branchId: h.branchId,
        batchId: h.batchId,
        dueOn: h.dueOn,
        title: `Homework due ${when}: ${h.title}`.slice(0, 160),
        body: `${h.subject ? `${h.subject} · ` : ""}${batchName} · due ${formatDate(h.dueOn)}. Mark it done on the Homework page once you have finished.`,
      });
      reminded++;
    });
  }
  return { reminded };
}

registerJob("homework_reminders", async (db, _job, ctx) => {
  const r = await sendHomeworkReminders(db, ctx.now);
  return { result: r };
});
