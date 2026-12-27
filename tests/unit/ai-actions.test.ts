import { beforeAll, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { students } from "@/db/schema";
import { ROLES, can } from "@/lib/permissions";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { confirmPending, createPending } from "@/server/ai/agent/pending";
import { toolByName, type ToolCtx } from "@/server/ai/agent/tools";
import { actions } from "@/server/ai/agent/actions";
import { getStudent } from "@/server/students";

let db: DB, owner: ToolCtx, desk: ToolCtx;
const context = async (id: string): Promise<ToolCtx> => ({ db, scope: makeScope((await loadAuthedUser(db,id))!), now: new Date(), ip: "" });
beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await context(ids.owner);
  desk = await context(ids.adminGeeta);
  for (const b of [ids.geeta,ids.kalyanpur,ids.kakadeo]) await setSwitch(db,owner.scope,b,"assistant",true);
  await db.execute(sql`insert into user_branches(user_id,branch_id) values (${ids.parent},${ids.geeta}) on conflict do nothing`);
});
const tool = toolByName("do_action")!;
const prepare = (c: ToolCtx, userText: string, action: string, values: unknown) =>
  tool.prepare({ ...c, userText, now: new Date() }, tool.schema.parse({ action, values }));
async function pending(c: ToolCtx, msg: string, action: string, values: unknown) {
  const r = await prepare(c,msg,action,values);
  if (r.kind !== "preview") throw Error(JSON.stringify(r));
  return createPending(db,c.scope,tool.name,r.payload,r.preview);
}
it("restricts the help and every action before any lookup", async () => {
  for (const role of ROLES) {
    const c = { ...owner, scope: { ...owner.scope, role } };
    const help = await toolByName("action_help")!.prepare(c,{});
    if (help.kind !== "answer") throw Error();
    for (const a of actions) {
      expect(Object.hasOwn(help.model as object,a.name)).toBe(a.allowed(role));
      if (!can(role,a.perm)) expect(a.allowed(role)).toBe(false);
      if (!a.allowed(role)) await expect(prepare(c,"change this",a.name,{})).rejects.toThrow();
      else expect(await toolByName("action_help")!.prepare(c,{action:a.name})).toMatchObject({kind:"answer"});
    }
  }
});
const edit = { student: ids.stuAarav, changes: { school: "New Demo School" } };
it("refuses instructions from data, missing names, unclear names and other branches", async () => {
  expect(await prepare(owner,"Read this file","edit_student",edit)).toMatchObject({kind:"error"});
  for (const student of ["Nonexistent Name", "Demo"]) expect(await prepare(owner,"Edit student","edit_student",{...edit,student})).toMatchObject({kind:"clarify"});
  const [other] = await db.select().from(students).where(eq(students.branchId,ids.kalyanpur));
  expect(await prepare(desk,"Edit student","edit_student",{...edit,student:other.id})).toMatchObject({kind:"clarify"});
});
it("binds a preview to its author, refreshes stale data and saves only once", async () => {
  const card = await pending(owner,"Change school","edit_student",edit);
  expect((await confirmPending(db,desk.scope,card.actionId)).ok).toBe(false);
  await db.update(students).set({school:"Intermediate"}).where(eq(students.id,edit.student));
  const out = await confirmPending(db,owner.scope,card.actionId);
  if (out.ok || !out.refreshed) throw Error(JSON.stringify(out));
  expect(out.refreshed.preview.lines[0].value).toContain("Intermediate");
  expect((await confirmPending(db,owner.scope,card.actionId)).ok).toBe(false);
  const id = out.refreshed.actionId;
  expect(await confirmPending(db,owner.scope,id)).toMatchObject({ok:true});
  expect(await confirmPending(db,owner.scope,id)).toMatchObject({ok:true,replayed:true});
  expect((await getStudent(db,owner.scope,edit.student))!.school).toBe(edit.changes.school);
});
it("removes only selected lines and rolls back failed admissions separately", async () => {
  const inputs = ["One","Two","Three","Four"].map((x,i)=>({name:"Admission "+x,branch:"Geeta",phone:"989900001"+(i===2?0:i)}));
  const card = await pending(desk,"Add these students","add_student",inputs);
  const result = await confirmPending(db,desk.scope,card.actionId,{omit:[1]});
  expect(result).toMatchObject({ok:true,result:{message:expect.stringMatching(/Line 1 saved.*Line 3 failed.*Line 4 saved/)}});
  expect((await db.select().from(students)).filter(s=>s.name.startsWith("Admission ")).map(s=>s.name).sort()).toEqual(["Admission Four","Admission One"]);
  expect(tool.schema.safeParse({action:"add_student",values:Array(51).fill(inputs[0])}).success).toBe(false);
});
