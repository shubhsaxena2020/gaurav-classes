import { expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { createTestDb } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { batches, feeInstalments, payments } from "@/db/schema";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { confirmPending, createPending } from "@/server/ai/agent/pending";
import { toolByName } from "@/server/ai/agent/tools";
import { duesSummary, enrolmentFees, recordPayment } from "@/server/fees";
import { listEnrolments, moveEnrolment } from "@/server/students";
import { recentMarks, rebuildMonthly } from "@/server/attendance";
import { todayIST } from "@/lib/money";

it("moves three accounts intact, keeps old attendance and accepts the next paisa", async () => {
  const db = await createTestDb("multi");
  const scope = makeScope((await loadAuthedUser(db, ids.owner))!);
  await setSwitch(db, scope, ids.geeta, "assistant", true);
  const ctx = { db, scope, now: new Date(), ip: "", userText: "Move these three students" };
  const from = ids.batchGnMaths10, to = ids.batchGnScience12;
  const rows = (await listEnrolments(db, scope, { batchId: from, status: "active" })).slice(0,3);
  expect(rows).toHaveLength(3);
  const keys = rows.map(r => r.id);
  const snapshot = async () => ({
    total: await duesSummary(db, scope),
    accounts: (await enrolmentFees(db, scope, keys)).map(f => [f.enrolmentId,f.paidPaise,f.refundedPaise,f.balancePaise,f.status]),
    receipts: await db.select().from(payments).where(inArray(payments.enrolmentId, keys)).orderBy(payments.id),
    schedule: await db.select().from(feeInstalments).where(inArray(feeInstalments.enrolmentId, keys)).orderBy(feeInstalments.id),
    marks: await recentMarks(db, ids.stuDemo),
  });
  const before = await snapshot();
  expect(before.receipts.length).toBeGreaterThan(0);
  expect(before.schedule.length).toBeGreaterThan(0);
  expect(before.marks.length).toBeGreaterThan(0);
  const tool = toolByName("do_action")!;
  const prepare = (fees?: string) => tool.prepare(ctx, { action:"move_batch", values: rows.map(e => ({student:e.studentId,from,to,fees})) });
  expect(await prepare()).toMatchObject({kind:"clarify", question:expect.stringContaining("unpaid")});
  const preview = await prepare("carry");
  if (preview.kind !== "preview") throw Error(JSON.stringify(preview));
  const card = await createPending(db, scope, tool.name, preview.payload, preview.preview);
  const saved = await confirmPending(db,scope,card.actionId);
  expect(saved.ok,JSON.stringify(saved)).toBe(true);
  await rebuildMonthly(db,from,todayIST().slice(0,7));
  expect(await snapshot()).toEqual(before);
  const moved = await enrolmentFees(db,scope,keys);
  expect(moved.every(f=>f.batchId===to)).toBe(true);
  await expect(moveEnrolment(db,scope,{id:keys[0],from,to})).rejects.toThrow(/changed/);
  await expect(moveEnrolment(db,{...scope,all:false,branchIds:[ids.kakadeo]}, {id:keys[0],from:to,to:from})).rejects.toThrow();
  const f = moved.find(f=>f.balancePaise>0)!;
  await recordPayment(db, scope, {enrolmentId:f.enrolmentId,amountPaise:1,mode:"cash"});
  expect((await duesSummary(db,scope)).balancePaise).toBe(before.total.balancePaise-1);
  await db.update(batches).set({capacity:1}).where(eq(batches.id,to));
  await moveEnrolment(db,scope,{id:keys[0],from:to,to:from});
  await expect(moveEnrolment(db,scope,{id:keys[0],from,to})).rejects.toThrow(/full/);
});
