import { beforeAll, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { students } from "@/db/schema";
import * as s from "@/db/schema";
import { todayIST, addDays } from "@/lib/money";
import { addChapter, addItem } from "@/server/content";
import { createTest } from "@/server/tests";
import { createLeaveRequest } from "@/server/requests";
import { addRemark } from "@/server/remarks";
import { listPayments } from "@/server/fees";
import { listSlots, formatHm } from "@/server/timetable";
import { addExtraClass, ensureOccurrences } from "@/server/occurrences";
import { single } from "@/lib/store";
import { aiScope } from "@/server/ai/agent/call";
import { ROLES, can } from "@/lib/permissions";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { confirmPending, createPending } from "@/server/ai/agent/pending";
import { toolByName, type ToolCtx } from "@/server/ai/agent/tools";
import { actions } from "@/server/ai/agent/actions";
import { foreignField } from "@/server/ai/agent/change-request";
import { runTurn } from "@/server/ai/agent/loop";
import type { ChatLlm } from "@/server/ai/agent/llm";
import { getStudent } from "@/server/students";

let db: DB, owner: ToolCtx, desk: ToolCtx;
const context = async (id: string): Promise<ToolCtx> => ({ db, scope: makeScope((await loadAuthedUser(db, id))!), now: new Date(), ip: "" });
beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await context(ids.owner);
  desk = await context(ids.adminGeeta);
  for (const b of [ids.geeta, ids.kalyanpur, ids.kakadeo]) await setSwitch(db, owner.scope, b, "assistant", true);
  await db.execute(sql`insert into user_branches(user_id,branch_id) values (${ids.parent},${ids.geeta}) on conflict do nothing`);
});
const tool = toolByName("do_action")!;
const prepare = (c: ToolCtx, userText: string, action: string, values: unknown) =>
  tool.prepare({ ...c, userText, now: new Date() }, tool.schema.parse({ action, values }));
async function pending(c: ToolCtx, msg: string, action: string, values: unknown) {
  const r = await prepare(c, msg, action, values);
  if (r.kind !== "preview") throw Error(JSON.stringify(r));
  return createPending(db, c.scope, tool.name, r.payload, r.preview);
}
it("offers permitted screen controls without creating a refund preview or exposing passwords",async()=>{
  const [p]=await listPayments(db,desk.scope,{limit:1});
  expect(actions.some(a=>a.name==="refund")).toBe(false);
  expect(await prepare(desk,"Refund this receipt","refund",{receipt:p.receiptLabel})).toMatchObject({
    kind:"answer",card:{href:"/fees/ledger/"+p.enrolmentId}});
  await expect(prepare(await context(ids.teacherMath),"Refund this receipt","refund",{receipt:p.receiptLabel})).rejects.toThrow();
  for(const [action,href] of Object.entries({sign_in:"/account",change_password:"/account",student_login:"/students",
    reset_password:"/staff",delete_branch:"/centre",connect_account:"/classes",refund:"/fees/payments"}))
    expect(await toolByName("action_help")!.prepare(owner,{action})).toMatchObject({kind:"answer",card:{href}});
});

it("restricts the help and every action before any lookup", async () => {
  for (const role of ROLES) {
    const c = { ...owner, scope: { ...owner.scope, role } };
    const help = await toolByName("action_help")!.prepare(c, {});
    if (help.kind !== "answer") throw Error();
    for (const a of actions) {
      expect(Object.hasOwn(help.model as object, a.name)).toBe(a.allowed(role));
      if (!can(role, a.perm)) expect(a.allowed(role)).toBe(false);
      if (!a.allowed(role)) await expect(prepare(c, "change this", a.name, {})).rejects.toThrow();
      else expect(await toolByName("action_help")!.prepare(c, { action: a.name })).toMatchObject({ kind: "answer" });
    }
  }
});
it("keeps the original weekly class on a clash", async () => {
  const slots = () => listSlots(db, owner.scope, { batchId: ids.batchGnMaths10 });
  const [first, other] = await slots();
  const p = await pending(owner, "Replace the weekly class", "change_slot", {
    batch:first.batchId, weekday:first.weekday, start:formatHm(first.startMin),
    changes:{ weekday:other.weekday, start:formatHm(other.startMin), end:formatHm(other.endMin) },
  });
  expect(JSON.stringify(p)).toContain("Families are not notified");
  expect(await confirmPending(db,owner.scope,p.actionId)).toMatchObject({ok:false,error:expect.stringMatching(/clash/i)});
  expect(await slots()).toContainEqual(first);
});
const edit = { student: ids.stuAarav, changes: { school: "New Demo School" } };
it("retries one serialization conflict, leaves the same card usable after two and never reverses twice", async () => {
  const before = (await getStudent(db,owner.scope,ids.stuAarav))!.school;
  const card = await pending(owner,"Correct the school","edit_student",edit);
  const conflict = {cause:{code:"40001"}};
  const spy = vi.spyOn(db,"transaction").mockRejectedValueOnce(conflict).mockRejectedValueOnce(conflict);
  try {
    expect(await confirmPending(db,owner.scope,card.actionId)).toEqual({ok:false,error:"Someone else changed this. Please confirm again."});
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRejectedValueOnce(conflict);
    expect((await confirmPending(db,owner.scope,card.actionId)).ok).toBe(true);
  } finally { spy.mockRestore(); }
  const undo = await pending(owner,"Undo that","undo",{});
  expect((await confirmPending(db,owner.scope,undo.actionId)).ok).toBe(true);
  expect(await confirmPending(db,owner.scope,undo.actionId)).toMatchObject({ok:true,replayed:true});
  expect(await prepare(owner,"Undo that","undo",{})).toMatchObject({kind:"clarify"});
  expect((await getStudent(db,owner.scope,ids.stuAarav))!.school).toBe(before);
});

it("restores enrolment, status, plan and transfer details through a second confirmation", async () => {
  const run = async (action:string,values:unknown) => {
    const p = await pending(owner,"Please do this",action,values);
    const result = await confirmPending(db,owner.scope,p.actionId);
    expect(result.ok,action + JSON.stringify(result)).toBe(true);
  };
  const undo = () => run("undo",{});
  const student=ids.stuMeera,batch=ids.batchGnMaths10;
  await run("student_active",{student,active:false});
  await undo();
  expect((await getStudent(db,owner.scope,student))!.active).toBe(true);
  await run("enrol_student",{student,batch});
  await undo();
  await run("enrol_student",{student,batch});
  await run("assign_fee_plan",{student,batch,plan:"Class 10 Annual"});
  await undo();
  const read = async () => (await db.select().from(s.enrolments).where(eq(s.enrolments.studentId,student))).find(e=>e.batchId===batch);
  expect(await read()).toMatchObject({feePlanId:null,totalFeePaise:0});
  await run("leave_batch",{student,batch,status:"completed"});
  await undo();
  const original = await read();
  expect(original?.status).toBe("active");
  await expect(pending(owner,"Move her", "move_batch",{student,from:batch,to:ids.batchGnScience12}).then(
    async p => { const result = await confirmPending(db,owner.scope,p.actionId); if (!result.ok) throw Error(result.error); }
  )).rejects.toThrow(/already exists/);
  const before = await db.select().from(s.enrolments).where(eq(s.enrolments.studentId,ids.stuAarav));
  await run("move_batch",{student:ids.stuAarav,from:batch,to:ids.batchGnScience12});
  await undo();
  const after = await db.select().from(s.enrolments).where(eq(s.enrolments.studentId,ids.stuAarav));
  expect(after[0]).toMatchObject({id:before[0].id,joinedOn:before[0].joinedOn,batchId:before[0].batchId,status:"active"});
  await run("leave_batch",{student,batch,status:"dropped"});
});
it("changes the next weekly class only once when today is already marked",async () => {
  const today = todayIST(), weekday = new Date(today).getUTCDay() || 7;
  const batch = ids.batchGnMaths10;
  const [slot] = await db.insert(s.timetableSlots).values({branchId:ids.geeta,batchId:batch,weekday,startMin:1020,endMin:1050,subject:"Marked weekly"}).returning();
  const [lesson] = await db.insert(s.timetableOccurrences).values({branchId:ids.geeta,batchId:batch,slotId:slot.id,date:today,startMin:1020,endMin:1050,status:"completed"}).returning();
  await db.insert(s.attendanceSheets).values({branchId:ids.geeta,batchId:batch,occurrenceId:lesson.id,sheetDate:today,rosterSize:3});
  const card = await pending(owner,"Shift the class to 6","change_slot",{batch,weekday,start:"17:00",changes:{start:"18:00",end:"18:30"}});
  expect(JSON.stringify(card)).toContain("Already marked today");
  const result=await confirmPending(db,owner.scope,card.actionId);
  expect(result.ok,JSON.stringify(result)).toBe(true);
  await ensureOccurrences(db,{from:today,to:addDays(today,7),batchIds:[batch]});
  const rows=await db.select().from(s.timetableOccurrences).where(eq(s.timetableOccurrences.batchId,batch));
  expect(rows.find(r=>r.id===lesson.id)?.status).toBe("completed");
  expect(rows.filter(r=>r.subject==="Marked weekly").map(r=>r.date)).toEqual([addDays(today,7)]);
});

it("opens sensitive settings on the authorised dashboard screen", async () => {
  for (const page of ["account","staff/new","assistant","system","fees/close","ai","imports"]) {
    expect(await toolByName("open_page")!.prepare(owner,{page})).toMatchObject({kind:"answer",card:{href:"/"+page},summary:expect.any(String)});
  }
  await expect(toolByName("open_page")!.prepare(await context(ids.parent),{page:"system"})).rejects.toThrow();
});
it("routes staff tools and guarded family chat to the same pending action", async () => {
  const parent = await context(ids.parent);
  for (const [ctx, prompt, action, values] of [
    [owner, "Change Aarav's school to Demo School","edit_student",{student:"Aarav",changes:{school:"Demo School"}}],
    [{...parent,child:ids.stuDemo},"Request a bonafide certificate for a scholarship","request_document",{type:"bonafide",purpose:"Scholarship"}]
  ] as const) {
    let called=false;
    const llm:ChatLlm={name:"demo",model:"demo",async chat(_,opts){
      if(called) return {content:"Check the preview.",toolCalls:[]};
      called=true;
      expect(opts?.tools?.map(t=>t.function.name)).toEqual(expect.arrayContaining(["do_action","action_help"]));
      return {content:null,toolCalls:[{id:"a",type:"function",function:{name:"do_action",arguments:JSON.stringify({action,values})}}]};
    }};
    const result=await runTurn({...ctx,llm},prompt);
    expect(result.cards,result.text).toContainEqual(expect.objectContaining({type:"preview",tool:"do_action"}));
  }
  await expect(prepare({...parent,child:ids.stuAarav},"Request a document","request_document",{type:"bonafide"})).rejects.toThrow();
});
it("refuses instructions from data, missing names, unclear names and other branches", async () => {
  // Source checks run in the tool loop before the action is prepared.
  expect(foreignField({values:edit},"Read this file",["New Demo School"])).toBeTruthy();
  expect(foreignField({values:{name:"Other",phone:"9123456789"}},"Add this contact",["Other 9123456789"])).toBeTruthy();
  expect(foreignField({values:{request:"Demo",decision:"reject",reason:"Policy"}},"Approve this leave",["Policy"])).toBe("reason");
  expect(await prepare(owner, "List refund requests", "refund", {})).toMatchObject({ kind: "answer", card:{href:"/fees/payments"} });
  expect(await prepare(owner, "Change staff password", "edit_staff", { staff: "Demo", password: "placeholder" })).toMatchObject({ kind: "clarify" });
  for (const student of ["Nonexistent Name", "Demo"])
    expect(await prepare(owner, "Edit student", "edit_student", { ...edit, student })).toMatchObject({ kind: "clarify" });
  const [other] = await db.select().from(students).where(eq(students.branchId, ids.kalyanpur));
  expect(await prepare(desk, "Edit student", "edit_student", { ...edit, student: other.id })).toMatchObject({ kind: "clarify" });
});
it("binds a preview to its author, refreshes stale data and saves only once", async () => {
  const card = await pending(owner, "Change school", "edit_student", edit);
  expect((await confirmPending(db, desk.scope, card.actionId)).ok).toBe(false);
  await db.update(students).set({ school: "Intermediate" }).where(eq(students.id, edit.student));
  const out = await confirmPending(db, owner.scope, card.actionId);
  if (out.ok || !out.refreshed) throw Error(JSON.stringify(out));
  expect(out.refreshed.preview.lines[0].value).toContain("Intermediate");
  expect((await confirmPending(db, owner.scope, card.actionId)).ok).toBe(false);
  const id = out.refreshed.actionId;
  expect(await confirmPending(db, owner.scope, id)).toMatchObject({ ok: true });
  expect(await confirmPending(db, owner.scope, id)).toMatchObject({ ok: true, replayed: true });
  expect((await getStudent(db, owner.scope, edit.student))!.school).toBe(edit.changes.school);
});
it("removes only selected lines and rolls back failed admissions separately", async () => {
  const inputs = ["One", "Two", "Three", "Four"].map((x, i) => ({ name: "Admission " + x, branch: "Geeta", phone: "989900001" + (i === 2 ? 0 : i) }));
  const card = await pending(desk, "Add these students", "add_student", inputs);
  const result = await confirmPending(db, desk.scope, card.actionId, { omit: [1] });
  expect(result).toMatchObject({ ok: true, result: { message: expect.stringMatching(/Line 1 saved.*Line 3 failed.*Line 4 saved/) } });
  expect(
    (await db.select().from(students))
      .filter((s) => s.name.startsWith("Admission "))
      .map((s) => s.name)
      .sort(),
  ).toEqual(["Admission Four", "Admission One"]);
  expect(tool.schema.safeParse({ action: "add_student", values: Array(51).fill(inputs[0]) }).success).toBe(false);
});

it("undo uses the latest confirmed change and itself waits for confirmation", async () => {
  const [hw] = await db
    .insert(s.homework)
    .values({ branchId: ids.geeta, batchId: ids.batchGnMaths10, title: "Undo demo", dueOn: todayIST(), createdBy: ids.owner })
    .returning();
  const card = await pending(owner, "Lock homework", "lock_homework", { batch: hw.batchId, homework: hw.id, locked: true });
  expect((await confirmPending(db, owner.scope, card.actionId)).ok).toBe(true);
  const undo = await pending(owner, "Undo that", "undo", {});
  const live = async () => (await db.select().from(s.homework).where(eq(s.homework.id, hw.id)))[0].lockedAt;
  expect(await live()).not.toBeNull();
  expect((await confirmPending(db, owner.scope, undo.actionId)).ok).toBe(true);
  expect(await live()).toBeNull();
});

// Exercise each allowed role against real dashboard functions, rolling back the complete scenario between roles.
it.each([ids.owner, ids.adminGeeta, ids.teacherMath, ids.student, ids.parent])("runs every permitted catalogue entry for %s", async (id) => {
  const actor = await context(id),
    teacher = await context(ids.teacherMath);
  const finished = new Error("rollback fixture");
  try {
    await db.transaction(async (raw) => {
      const tx = raw as unknown as DB;
      const c = { ...actor, db: tx, scope: await aiScope(tx, actor.scope, "assistant"), actionId: crypto.randomUUID() };
      const branchId = ids.geeta,
        batch = ids.batchGnMaths10,
        branch = "Geeta Nagar",
        student = ids.stuAarav;
      const tomorrow = addDays(todayIST(), 1),
        day = addDays(todayIST(), 5);
      const slot = { batch, weekday: 7, start: "05:00", end: "05:30", room: "West", teacher: ids.teacherMath, subject: "Maths" };
      const extra = {
        batchId: batch,
        date: day,
        start: "05:30",
        end: "06:00",
        room: "Annex",
        teacherId: ids.teacherMath,
        subject: "Maths",
        reasonCode: "other",
      };
      await addExtraClass(tx, teacher.scope, extra);
      const leave = await createLeaveRequest(
        tx,
        { id: ids.student, name: "Demo Student", role: "student" },
        { kind: "leave", from: tomorrow, to: tomorrow, reason: "Trip" },
      );
      await tx.insert(s.homework).values({ branchId, batchId: batch, title: "Fractions demo", dueOn: day, createdBy: ids.teacherMath });
      await tx
        .insert(s.announcements)
        .values({ branchId, batchId: batch, title: "Demo meetup", body: "Meet after school", createdBy: ids.teacherMath, audienceFrozen: true });
      await addRemark(tx, teacher.scope, { studentId: ids.stuAarav, body: "Sample feedback" });
      const chapter = await addChapter(tx, teacher.scope, batch, "New practice");
      await addItem(tx, teacher.scope, batch, {
        chapterId: chapter.id,
        type: "link",
        title: "Extra reading",
        lang: "en",
        source: "https://example.org/lesson",
        allowDownload: false,
        publish: "now",
      });
      const [q] = await tx.select().from(s.questions).where(eq(s.questions.branchId, branchId));
      const draft = await createTest(tx, teacher.scope, {
        batchId: batch,
        title: "New draft",
        startsAt: new Date(day + "T07:00:00Z"),
        endsAt: new Date(day + "T08:00:00Z"),
        durationMin: 30,
        marks: 100,
        negative: 0,
        picks: [{ questionId: q.id }],
      });
      const [closed] = await tx
        .insert(s.tests)
        .values({
          branchId,
          batchId: batch,
          title: "Closed demo",
          status: "published",
          startsAt: new Date(Date.now() - 7200000),
          endsAt: new Date(Date.now() - 3600000),
          durationMin: 30,
          resultsPublishedAt: new Date(Date.now() - 10000),
        })
        .returning();
      await tx
        .insert(s.attempts)
        .values({
          branchId,
          batchId: batch,
          testId: closed.id,
          studentId: ids.stuDemo,
          startedAt: closed.startsAt,
          deadlineAt: closed.endsAt,
          submittedAt: closed.endsAt,
          scoreHundredths: 0,
        });
      await tx
        .insert(s.studentNotes)
        .values({
          branchId,
          batchId: batch,
          studentId: ids.stuDemo,
          title: "Revision list",
          fileType: "pdf",
          storageKind: "local",
          storageRef: "fixture",
        });
      await tx.insert(s.storeProducts).values({ branchId, name: "Demo booklet", kind: "Book", price: 1000, mrp: 2000, stock: 10 });
      await tx
        .insert(s.storeOrders)
        .values({
          branchId,
          name: "Demo",
          phone: "9000000001",
          number: "Demo-123",
          lines: [single("Book", 1000)],
          total: 1000,
          mode: "cash",
          token: crypto.randomUUID(),
          address: "",
          utr: "",
          status: "New",
          timeline: [],
        });
      await tx.insert(s.studentNotes).values({branchId,batchId:batch,studentId:ids.stuDemo,title:"Shared formulas",
        status:"pending",fileType:"pdf",storageKind:"local",storageRef:"pending-fixture"});
      const cases: Record<string, Record<string, unknown>> = {
        live_class: { operation: "plan", batch, date: day, time: "18:00", subject: "Percentage", provider: "youtube", link: "https://youtu.be/abcdefghijk" },
        add_student: { name: "Sample Learner", phone: "9001234556", branch },
        edit_student: edit,
        student_active: { student: ids.stuKabir, active: false },
        enrol_student: { student: ids.stuMeera, batch },
        assign_fee_plan: { student: ids.stuMeera, batch, plan: "Class 10 Annual" },
        moderate_note: { note: "Shared formulas", decision: "approve" },
        leave_batch: { student: ids.stuMeera, batch, status: "completed" },
        save_course: { name: "New course" },
        course_active: { course: "New course", active: false },
        add_subject: { course: ids.progJunior, subject: "Algebra" },
        remove_subject: { course: ids.progJunior, subject: "Algebra" },
        save_batch: { branch, course: ids.progJunior, name: "Sample batch", capacity: 30, teachers: [ids.teacherMath] },
        batch_active: { batch: "Sample batch", active: false },
        edit_staff: { staff: ids.teacherMath, name: "Maths instructor" },
        add_slot: slot,
        change_slot: { batch, weekday: 7, start: slot.start, changes: { room: "North" } },
        remove_slot: { batch, weekday: 7, start: slot.start },
        extra_class: {
          batch,
          date: tomorrow,
          start: "04:30",
          end: "05:00",
          subject: "Maths",
          room: "Spare",
          teacher: ids.teacherMath,
          reason: "other",
        },
        undo_class: { change: tomorrow + " 04:30" },
        change_class: { batch, date: day, start: extra.start, action: "room", room: "Room 15", reason: "other" },
        substitute: { batch, date: day, start: extra.start, teacher: ids.teacherPhysics, reason: "illness" },
        closure: { branch, dateFrom: day, dateTo: day, title: "Holiday test", kind: "holiday" },
        undo_closure: { closure: "Holiday test" },
        decide_request: { request: leave.id, decision: "reject", reason: "Dates need correction" },
        reject_enquiry: { name: "Tanvi", reason: "Joined another batch" },
        republish_notice: { notice: "Demo meetup" },
        remove_notice: { notice: "Demo meetup" },
        lock_homework: { batch, homework: "Fractions demo", locked: true },
        remove_homework: { batch, homework: "Fractions demo" },
        edit_test: { test: draft.id, title: "Revised paper", minutes: 25 },
        test_results: { test: closed.id, publish: false },
        remove_test: { test: draft.id },
        hide_material: { batch, item: "Extra reading" },
        remove_material: { batch, item: "Extra reading" },
        add_remark: { student, body: "Nice progress" },
        edit_remark: { student, remark: "Nice progress", body: "Good work" },
        remove_remark: { student, remark: "Sample feedback" },
        add_unit: { batch, title: "Demo unit", subject: "Geometry", targetDate: day },
        unit_date: { batch, unit: "Demo unit", targetDate: tomorrow },
        cover_unit: { batch, unit: "Demo unit", covered: true },
        remove_unit: { batch, unit: "Demo unit" },
        edit_product: { product: "Demo booklet", price: 12, stock: 11 },
        order_status: { order: "Demo-123", status: "Cancelled", reason: "Wrong book" },
        edit_contact: { branch, timings: "Monday evenings" },
        add_contact: { branch, name: "Front Desk", role: "Office", phone: "9123456780" },
        remove_contact: { branch, name: "Front Desk" },
        link_parent: { student, parent: "Demo Parent" },
        unlink_parent: { student, parent: "Demo Parent" },
        add_expense: {branch,amount:100,purpose:"Stationery"},
        enter_marks: {student,batch,test:"Offline practice",score:13,maximum:20},
        make_test: {batch,title:"Short quiz",date:tomorrow,start:"15:00",end:"16:00",durationMin:20,count:1},
        late_fee: {amount:500,batch},
        cancel_classes: {date:day,batch,reason:"weather"},
        move_batch: { student: "ALL", from: batch, to: ids.batchGnScience12 },
        ask_leave: { from: day, to: day, kind: "leave", reason: "Travel" },
        request_document: { type: "bonafide", purpose: "Scholarship" },
        withdraw_request: { id: "Scholarship" },
        homework_done: { homework: "Fractions demo", done: true },
        share_note: { note: "Revision list", share: true },
        start_practice: { test: closed.id },
      };
      expect(Object.keys(cases).sort()).toEqual(actions.map((a) => a.name).sort());
      for (const [name, values] of Object.entries(cases)) {
        const a = actions.find((a) => a.name === name)!;
        if (!a.allowed(c.scope.role)) continue;
        if (id === ids.adminGeeta || id === ids.teacherMath || id === ids.student || id === ids.parent) {
          const outside = { ...c, scope: { ...c.scope, branchIds: [ids.kalyanpur] } };
          await expect(a.prepare(outside, values), name + " should refuse the other branch").rejects.toThrow();
        }
        try {
          const plan = await a.prepare(c, values);
          for (const line of Array.isArray(plan) ? plan : [plan]) {
            expect(line.line.value).toContain("→");
            await line.run(tx);
          }
        } catch (error) {
          throw new Error(name + " for " + c.scope.role + " failed: " + String(error), { cause: error });
        }
      }
      throw finished;
    });
  } catch (e) {
    if (e !== finished) throw e;
  }
});
