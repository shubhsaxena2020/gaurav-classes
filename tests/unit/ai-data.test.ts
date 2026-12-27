import { beforeAll, expect, it } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { execRows } from "@/server/attendance";
import { toolsFor, toolDefs, type ToolCtx } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";
import { datasetsFor } from "@/server/ai/agent/data";
import { refreshReport } from "@/server/ai/agent/reports";

let db: DB, owner: ToolCtx;
async function context(id: string): Promise<ToolCtx> {
  return { db, scope: makeScope((await loadAuthedUser(db, id))!), ip: "", now: new Date(), results: new WorkResults() };
}
beforeAll(async () => {
  db = await createTestDb("multi");
  // The legacy multi-branch fixture links this child but omits the parent's branch membership.
  await db.execute(sql`insert into user_branches(user_id,branch_id) values (${ids.parent}, ${ids.geeta}) on conflict do nothing`);
  owner = await context(ids.owner);
});
async function run(ctx: ToolCtx, name: string, args: unknown) {
  const t = toolsFor(ctx.scope.role).find(t => t.name === name)!;
  return t.prepare(ctx, t.schema.parse(args));
}
async function read(ctx: ToolCtx, dataset: string, opts: object = {}) {
  const r = await run(ctx, "query_data", { dataset, ...opts });
  if (r.kind !== "answer") throw Error(JSON.stringify(r));
  return ctx.results!.get((r.model as { ref: string }).ref)!;
}
async function number(q: SQL) {
  return Number(execRows<{ n: string }>(await db.execute(q))[0].n);
}
it("retains all records, limits only the sample and refreshes with current access", async () => {
  const r = await run(owner, "query_data", { dataset: "fees", limit: 1 });
  expect(r).toMatchObject({ kind: "answer", model: { row_count: await number(sql`select count(*) n from enrolments where status='active'`), sample: [expect.anything()] } });
  const source = owner.results!.all().at(-1)!.source;
  expect((await refreshReport(owner, source)).type).toBe("report");
  await expect(refreshReport(await context(ids.teacherMath), source)).rejects.toThrow();
});
it("offers only permitted datasets and hides legacy tools", async () => {
  expect(toolDefs(toolsFor("teacher")).find(t => t.function.name === "query_data")!.function.description).not.toContain("fees");
  expect(toolsFor("super_admin").some(t => t.name === "top_dues")).toBe(false);
  for (const d of datasetsFor("super_admin")) {
    const r = await read(owner, d.name);
    for (const row of r.rows) expect(Object.values(row), d.name).not.toContain(undefined);
  }
});
it("reads only the role catalogue and checks the selected child", async () => {
  const assigned = execRows<{ id: string }>(await db.execute(sql`select batch_id id from batch_teachers where teacher_id=${ids.teacherMath}`)).map(r => r.id);
  for (const id of [ids.teacherMath, ids.adminGeeta, ids.student, ids.parent]) {
    const ctx = await context(id);
    for (const d of datasetsFor(ctx.scope.role)) {
      const r = await read(ctx, d.name);
      for (const row of r.rows) {
        expect(Object.values(row), d.name).not.toContain(undefined);
        if (id === ids.teacherMath && row.batch_id) expect(assigned).toContain(row.batch_id);
      }
    }
    if (id === ids.teacherMath) expect((await read(ctx, "batches")).rows.map(r => r.batch_id).sort()).toEqual(assigned.sort());
    if (id === ids.parent || id === ids.student) {
      expect((await read(ctx, "fees")).rows.length).toBeGreaterThan(0);
      expect(await run(ctx, "query_data", { dataset: "students" })).toMatchObject({ kind: "error" });
    }
  }
  const parent = await context(ids.parent);
  parent.child = ids.stuAarav;
  await expect(read(parent, "fees")).rejects.toThrow();
});
