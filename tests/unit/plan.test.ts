import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createTestDb } from "@/db";
import { auditLog, branches, users } from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { AuthzError } from "@/lib/errors";
import { canAccessPath, ROLES } from "@/lib/permissions";
import { questions, status } from "@/lib/plan";
import { areas, countFeatures } from "@/lib/plan-features";
import { loadPlan, savePlanAnswer } from "@/server/plan";
import { makeScope, narrow } from "@/server/scope";

const answer = { question: "address", answer: "Example location", note: "Check map", later: false, confirmed: false };

describe("centre plan", () => {
  it("counts every circle once, including when the available areas change", () => {
    for (const rows of [areas, areas.slice(1), []]) {
      const items = rows.flatMap(r => r.items);
      const counts = countFeatures(rows);
      expect(new Set(items.map(i => i.name)).size).toBe(items.length);
      expect(counts.total).toBe(items.length);
      expect(counts.ready + counts.needs + counts.empty).toBe(counts.total);
      for (const key of ["ready", "needs", "empty"] as const) {
        expect(counts[key]).toBe(items.filter(f => f.state === key).length);
      }
      for (const item of items) {
        expect(!!item.href).toBe(item.state !== "empty");
        expect(!!item.missing).toBe(item.state !== "ready");
      }
    }
  });

  it("leaves the address open and never counts an unconfirmed banner value", () => {
    expect(questions.length).toBeLessThanOrEqual(20);
    expect(new Set(questions.map(q => q.id)).size).toBe(questions.length);
    expect(questions.find(q => q.id === "address")?.banner).toBeUndefined();
    for (const q of questions.filter(q => q.banner)) {
      const value = { ...answer, question: q.id, answer: q.banner! };
      expect(status(q, value)).toBe("To confirm");
      expect(status(q, { ...value, confirmed: true })).toBe("Answered");
      expect(status(q, { ...value, later: true })).toBe("Decide later");
    }
  });

  it("allows the owner including the demo Owner login, never other pilot roles or guests", () => {
    for (const role of [...ROLES, null]) expect(canAccessPath(role, "/plan")).toBe(role === "super_admin");
  });

  it("preserves newer answers when an offline draft retries", async () => {
    const db = await createTestDb(false);
    await db.insert(branches).values({ id: DEMO_IDS.geeta, code: "GC", name: "Sample centre" });
    await db.insert(users).values({ id: DEMO_IDS.owner, name: "Demo Owner", passwordHash: "!", role: "super_admin", phone: "9000000001" });
    const owner = makeScope({ id: DEMO_IDS.owner, role: "super_admin", name: "Demo Owner", branchIds: [] });
    const save = (data: unknown) => savePlanAnswer(db, owner, DEMO_IDS.geeta, data);
    const newer = { ...answer, answer: "New location", note: "New note" };
    const stamp = await save(newer);
    expect(await save(answer)).toMatchObject({ conflict: { ...newer, ...stamp } });
    expect(await loadPlan(db, owner, DEMO_IDS.geeta)).toEqual([{ ...newer, ...stamp }]);
  });

  it("scopes reads and updates, stamps the actor and audits without answer text", async () => {
    const db = await createTestDb("multi");
    const { geeta, kalyanpur } = DEMO_IDS;
    const owner = makeScope({ id: DEMO_IDS.owner, role: "super_admin", name: "Demo Owner", branchIds: [] });
    const scope = narrow(owner, geeta);
    const admin = makeScope({ id: DEMO_IDS.adminGeeta, role: "branch_admin", name: "Admin", branchIds: [geeta] });
    for (const [s, id] of [[scope, kalyanpur], [admin, geeta]] as const) {
      await expect(loadPlan(db, s, id)).rejects.toThrow(AuthzError);
      await expect(savePlanAnswer(db, s, id, answer)).rejects.toThrow(AuthzError);
    }
    await expect(savePlanAnswer(db, scope, geeta, { ...answer, question: "unknown" })).rejects.toThrow();
    await expect(savePlanAnswer(db, scope, geeta, { ...answer, savedBy: "spoof" })).rejects.toThrow();
    const initial = await savePlanAnswer(db, scope, geeta, answer);
    const revised = { ...answer, later: true, note: "Review later" };
    const stamp = await savePlanAnswer(db, scope, geeta, { ...revised, expectedVersion: initial.version });
    expect(stamp.version).not.toBe(initial.version);
    expect(await savePlanAnswer(db, scope, geeta, { ...answer, expectedVersion: initial.version })).toMatchObject({ conflict: revised });
    expect(stamp).toMatchObject({ by: owner.userName, when: expect.any(String) });
    expect(await loadPlan(db, scope, geeta)).toEqual([{ ...revised, ...stamp }]);
    expect(await loadPlan(db, owner, kalyanpur)).toEqual([]);
    const events = await db.select().from(auditLog).where(eq(auditLog.action, "plan.save"));
    expect(events).toHaveLength(2);
    for (const event of events) expect(event).toMatchObject({ userId: owner.userId, entityId: "address", details: {}, branchId: geeta });
    expect(JSON.stringify(events)).not.toContain(answer.answer);
  });
});
