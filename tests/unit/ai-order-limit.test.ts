import { beforeAll, expect, it } from "vitest";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { finishGenerationJob, JOB_LIMITS, orderWorkId, reserveGenerationJob } from "@/server/ai/testgen/jobs";

let db: DB;
beforeAll(async () => { db = await createTestDb("multi"); }, 120_000);
const reserve = async (workId?: string) => {
  const job = await reserveGenerationJob(db, { branchId: ids.geeta, userId: ids.teacherMath, useWeb: false, workId });
  await finishGenerationJob(db, job.jobId, { status: "failed" });
};

it("counts the continuations of one order as one generation an hour", async () => {
  for (let have = 0; have < JOB_LIMITS.perUserHour + 4; have++) await reserve(orderWorkId("first", "paper", have));
  for (let i = 1; i < JOB_LIMITS.perUserHour; i++) await reserve(orderWorkId("order " + i, "paper", 0));
  await expect(reserve(orderWorkId("one too many", "paper", 0))).rejects.toThrow(/test generations this hour/);
  await expect(reserve()).rejects.toThrow(/test generations this hour/);
  await reserve(orderWorkId("first", "paper", 99));
  // The same work tried again is a new paid attempt, order or not.
  await expect(reserve(orderWorkId("first", "paper", 99))).rejects.toThrow(/test generations this hour/);
}, 60_000);
