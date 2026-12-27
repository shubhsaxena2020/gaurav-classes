import { beforeAll, expect, it } from "vitest";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { eq } from "drizzle-orm";
import { liveEvents, notificationRecipients } from "@/db/schema";
import { createRoom, listRooms, rollCall, roomFor } from "@/server/live-classes";
import { roomCommand } from "@/server/live-room";
import { getSheet, rebuildMonthly, recentMarks } from "@/server/attendance";
import { centreNow } from "@/server/live-dashboard";
import { storeReport } from "@/server/store-reports";
import { calculate, financialYear, inWords, single } from "@/lib/store";
import { addOrderExamples } from "../fixtures/store-orders";
import { validGstin } from "@/lib/gst";
import { getBranch, updateBranch } from "@/server/branches";
import { saveFeePlan } from "@/server/fees";
import { formatINR, todayIST } from "@/lib/money";
import { makeScope } from "@/server/scope";
import { studentContext, viewerContext } from "@/server/access";
import { toActionError } from "@/lib/action";
import { closeCashDay, recordPayment, refundPayment, getCashDay, getLedger } from "@/server/fees";
import { catalogue, feeChoices } from "@/server/store-products";
import { attachReference, orderPage, changeOrder, placeOrder, reverseBill, selectedOrders, trackOrder } from "@/server/store-orders";
import { billById, collectBalance, issueBill, sharedBill } from "@/server/store-bills";

let db: DB;
const admin = makeScope({ id: ids.adminGeeta, name: "Demo", role: "branch_admin", branchIds: [ids.geeta] });
const sale = () => ({ name: "Test", phone: "9000000021", token: crypto.randomUUID(), mode: "cash" as const, studentId: ids.stuDemo, paid: 1000, round: false, lines: [single("Copies", 1000)] });
const cash = async () => (await getCashDay(db, admin, ids.geeta, todayIST())).expectedCashPaise;
beforeAll(async () => { db = await createTestDb(); }, 120000);

it("discounts before tax, allocates odd paise exactly and rounds once", () => {
  expect(calculate([{ ...single("A", 10000), qty: 2, discount: 1000, percent: true, rate: 1800 },
    { ...single("B", 103), discount: 3, rate: 500 }], true)).toMatchObject({ gross: 20103, discount: 2003, cgst: 1622, sgst: 1623, adjustment: -45, total: 21300 });
  expect(calculate([single("C", 150)], true).total).toBe(200);
  expect(() => calculate([{ ...single("D", 1), discount: 2 }], false)).toThrow();
  expect(inWords(123456789)).toBe("Rupees twelve lakh thirty four thousand five hundred sixty seven and eighty nine paise only");
  expect(financialYear("2027-03-31")).toBe("2026-27");
  expect(financialYear("2027-04-01")).toBe("2027-28");
});

it("uses a leading minus and validates the state, structure and check character", () => {
  expect(formatINR(-4980)).toBe("−₹49.80");
  expect(formatINR(-0)).toBe("₹0");
  expect(validGstin("09DEMPC1234A1Z2")).toBe(true);
  for (const bad of ["09DEMPC1234A1Z1", "09DEMPC1234A1", "00DEMPC1234A1Z2", "09DEMPC1234A0Z2"]) expect(validGstin(bad)).toBe(false);
});

it("displays the 40 order board and filters down to no orders in the selected scope", async () => {
  await addOrderExamples(db,ids.geeta);
  const board = await orderPage(db,admin,{});
  expect(board.rows).toHaveLength(40);
  expect(board.counts.map((c) => c.n)).toEqual([8,8,8,8,8]);
  expect((await orderPage(db,admin,{ view:"table",status:"Paid" })).rows).toHaveLength(8);
  expect((await orderPage(db,admin,{ date:"2020-01-01" })).rows).toHaveLength(0);
  expect((await orderPage(db,{ ...admin, branchIds:[ids.kalyanpur] },{})).counts).toEqual([]);
  expect((await orderPage(db,admin,{ q:"GC-SAMPLE1001" })).rows).toHaveLength(1);
});

it("requires owner registration, rejects stale GST and keeps the supply snapshot", async () => {
  const owner = makeScope({ id:ids.owner, name:"Owner", role:"super_admin", branchIds:[] });
  const centre = (await getBranch(db,owner,ids.geeta))!;
  const { name, code, address, phone, receiptPrefix } = centre;
  const details = { name,code,address,phone,receiptPrefix };
  const gstin = "09DEMPC1234A1Z2";
  const lines = [{ ...single("Service",10000), rate:1800, hsn:"9992" }];
  await expect(issueBill(db,admin,{ ...sale(),lines })).rejects.toThrow(/GSTIN/);
  await expect(saveFeePlan(db,admin,{branchId:ids.geeta,name:"Test plan",totalPaise:1000,instalments:1,firstDueDays:0,gapDays:1,gstPercent:5})).rejects.toThrow(/GSTIN/);
  await expect(updateBranch(db,admin,ids.geeta,{...details,gstin})).rejects.toThrow();
  await expect(updateBranch(db,owner,ids.geeta,{...details,gstin:"09DEMPC1234A1Z1"})).rejects.toThrow();
  await updateBranch(db,owner,ids.geeta,{...details,gstin});
  const b = await issueBill(db,admin,{...sale(),lines,gstin,supply:"07",paid:0});
  expect(b).toMatchObject({gstin,supply:"07",total:11800});
  expect(calculate(b.lines,false,true)).toMatchObject({cgst:0,sgst:0,igst:1800});
  expect(calculate(b.lines,false)).toMatchObject({cgst:900,sgst:900,igst:0});
  await updateBranch(db,owner,ids.geeta,{...details,gstin:""});
  await expect(issueBill(db,admin,{...sale(),gstin,lines})).rejects.toThrow(/changed/);
  expect(await billById(db,admin,b.id)).toMatchObject({gstin,supply:"07"});
});

it("shares one masked projection without the private IDs, phone or cancellation note", async () => {
  const b = await issueBill(db,admin,{...sale(),paid:0});
  await reverseBill(db,admin,b.id,"Private cancellation",false, 0);
  for (const key of [b.id,b.token,"bad",crypto.randomUUID()]) expect(await sharedBill(db,key)).toBeNull();
  const share = await sharedBill(db,b.shareToken);
  expect(share).toMatchObject({number:b.number,phone:"",name:"D•••"});
  for (const value of [b.phone,b.name,b.id,b.studentId!,b.token,b.branchId,"Private cancellation"]) expect(JSON.stringify(share)).not.toContain(value);
});

it("reserves once, never accepts a typed price, scopes reads and reverses paid orders once", async () => {
  const stock = async () => (await catalogue(db)).items.find((x) => x.name === "Study Bag")!;
  const p = await stock();
  const data = { ...sale(), address: "", utr: "", items: [{ id: p.id, price: p.price, qty: 1 }] };
  await expect(placeOrder(db, null, { ...data, items: [{ ...data.items[0], price: 1 }] })).rejects.toThrow();
  const o = await placeOrder(db, null, data);
  expect((await stock()).stock).toBe(p.stock - 1);
  expect(await trackOrder(db, o.number, "9000000022")).toBeNull();
  const outside = { ...admin, branchIds: [ids.kalyanpur] };
  expect(await selectedOrders(db, outside, [o.id])).toEqual([]);
  await expect(changeOrder(db, { ...admin, role: "teacher" }, o.id, "Paid")).rejects.toThrow();
  const b = (await changeOrder(db, admin, o.id, "Paid", { studentId: ids.stuDemo }))!;
  await expect(changeOrder(db, admin, o.id, "Paid")).rejects.toThrow();
  expect(await billById(db, outside, b.id)).toBeNull();
  expect(await billById(db, (await studentContext(db, ids.student2))!, b.id)).toBeNull();
  expect(await billById(db, (await viewerContext(db, { id: ids.parent, role: "parent" }))!, b.id)).toMatchObject({ paid: p.price });
  await reverseBill(db, admin, b.id, "Returned", true, b.paid);
  await expect(reverseBill(db, admin, b.id, "Again", true, b.paid)).rejects.toThrow();
  expect((await stock()).stock).toBe(p.stock);
  expect((await trackOrder(db, o.number, o.phone))?.status).toBe("Cancelled");
});

it("replays a matching last-item checkout once without repeating stock or events", async () => {
  const item = async () => (await catalogue(db)).items.find(p => p.name === "Study Bag")!;
  const p = await item();
  const count = () => db.$count(liveEvents, eq(liveEvents.kind, "order_placed"));
  const before = await count();
  const data = { ...sale(), address: "", utr: "", items: [{ id: p.id, price: p.price, qty: p.stock }] };
  const order = await placeOrder(db, null, data);
  expect((await placeOrder(db, null, data)).number).toBe(order.number);
  for (const changed of [{ phone: "9000000022" }, { address: "Another address" }, { items: [{ ...data.items[0], qty: 1 }] }])
    await expect(placeOrder(db, null, { ...data, ...changed })).rejects.toThrow(/already used/);
  expect((await item()).stock).toBe(0);
  expect(await count()).toBe(before + 1);
  await changeOrder(db, admin, order.id, "Cancelled", { expectedStatus: "New", reason: "Return stock" });
});

it("opens a digital batch after settlement and removes only that grant on cancellation", async () => {
  const product = (await catalogue(db)).items.find((p) => p.kind === "Recorded course")!;
  const batches = async () => (await studentContext(db, ids.student))!.batchIds;
  const original = await batches();
  const b = await issueBill(db, admin, { ...sale(), lines: [{ ...single(product.name, product.price), productId: product.id }] });
  expect(await batches()).toEqual(original);
  await collectBalance(db, admin, b.id, b.paid, b.total - b.paid, "upi");
  expect(await batches()).toContain(product.batchId);
  await reverseBill(db, admin, b.id, "Changed course", false, b.total);
  expect(await batches()).toEqual(original);
});

it("includes a settled course buyer in class notices, access and confirmed attendance", async () => {
  const p = (await catalogue(db)).items.find(x => x.kind === "Live course")!;
  const student = makeScope({ id: ids.student, name: "Student", role: "student", branchIds: [ids.geeta] });
  const notices = () => db.$count(notificationRecipients, eq(notificationRecipients.userId, ids.student));
  const before = await notices();
  const bill = await issueBill(db, admin, { ...sale(), lines: [{ ...single(p.name, p.price), productId: p.id }] });
  const start = () => createRoom(db, admin, { batchId: p.batchId, title: "Workshop", source: "board" });
  const first = await start();
  await expect(roomFor(db, student, first)).rejects.toThrow();
  await roomCommand(db, admin, first, { type: "end", recording: "" });
  expect(await notices()).toBe(before);
  await collectBalance(db, admin, bill.id, bill.paid, bill.total - bill.paid, "upi");
  const id = await start();
  expect((await listRooms(db, student)).map(r => r.id)).toContain(id);
  expect((await roomFor(db, student, id)).id).toBe(id);
  expect(await notices()).toBe(before + 1);
  await roomCommand(db, admin, id, { type: "end", recording: "" });
  const roll = await rollCall(db, admin, await roomFor(db, admin, id));
  expect(roll.filter(r => r.id === ids.stuDemo)).toHaveLength(1);
  await roomCommand(db, admin, id, { type: "confirm", present: [] });
  const room = await roomFor(db, admin, id);
  const sheet = await getSheet(db, admin, room.batchId, todayIST(), room.occurrenceId);
  expect(sheet.rows).toContainEqual(expect.objectContaining({ studentId: ids.stuDemo, status: "absent" }));
  expect(await recentMarks(db, ids.stuDemo)).toContainEqual({ batchId: p.batchId, date: todayIST(), status: "absent" });
  await reverseBill(db, admin, bill.id, "Course returned", false, bill.total);
  await rebuildMonthly(db, p.batchId!, todayIST().slice(0, 7));
  expect(await recentMarks(db, ids.stuDemo)).toContainEqual({ batchId: p.batchId, date: todayIST(), status: "absent" });
  await expect(roomFor(db, student, first)).rejects.toThrow();
  expect((await listRooms(db, student)).map(r => r.id)).not.toContain(first);
});

it("routes payments and refunds through the open fee bill until cancellation", async () => {
  const [fee] = await feeChoices(db, admin, ids.stuDemo);
  const enrolmentId = fee.enrolmentId!;
  const payment = { enrolmentId, amountPaise: 1000, mode: "cash" as const };
  const due = async () => (await getLedger(db, admin, enrolmentId))!;
  const start = (await due()).balancePaise;
  const bill = await issueBill(db, admin, { ...sale(), lines: [fee, single("Bag", 2500)], paid: 0 });
  const link = { billId: bill.id, error: expect.stringMatching(/bill/i) };
  expect(await recordPayment(db, admin, { ...payment, amountPaise: fee.price }).catch(toActionError)).toMatchObject(link);
  await collectBalance(db, admin, bill.id, 0, 1000, "cash");
  expect(await recordPayment(db, admin, payment).catch(toActionError)).toMatchObject(link);
  const receipt = (await due()).payments[0];
  expect(await refundPayment(db, admin, { paymentId: receipt.id, amountPaise: 1000, reason: "Return" }).catch(toActionError)).toMatchObject(link);
  expect((await due()).balancePaise).toBe(start - 1000);
  await reverseBill(db, admin, bill.id, "Cancelled sale", false, 1000);
  expect((await due()).balancePaise).toBe(start);
  await recordPayment(db, admin, payment);
  expect((await due()).balancePaise).toBe(start - 1000);
});

it("counts mixed and part payments once and refunds through the ledger", async () => {
  const before = await cash();
  const [fee] = await feeChoices(db, admin, ids.stuDemo);
  const due = async () => (await getLedger(db, admin, fee.enrolmentId!))!.balancePaise;
  const start = await due();
  const b = await issueBill(db, admin, { ...sale(), lines: [fee, single("Bag", 2500)] });
  expect(await due()).toBe(start - 1000);
  await collectBalance(db, admin, b.id, b.paid, b.total - b.paid, "cash");
  expect(await due()).toBe(start - fee.price);
  expect(await cash()).toBe(before + b.total);
  await reverseBill(db, admin, b.id, "Full return", true, b.total);
  expect(await due()).toBe(start);
  expect(await cash()).toBe(before);
});

it("rolls back duplicate form numbers and serialises parallel issues", async () => {
  const data = sale();
  const b = await issueBill(db, admin, data);
  await expect(issueBill(db, admin, data)).rejects.toThrow();
  const batch = await Promise.all(Array.from({ length: 6 }, () => issueBill(db, admin, sale())));
  const n = Number(b.number.split("/").pop());
  expect(batch.map((x) => Number(x.number.split("/").pop())).sort((a,b) => a-b)).toEqual([1,2,3,4,5,6].map((i) => n + i));
});

it("uses snapshots for sales, outstanding bills and stock in a single scope", async () => {
  const p = (await catalogue(db)).items.find((p) => p.name === "Study Bag")!;
  const b = await issueBill(db,admin,{ ...sale(), paid: 0, lines: [{ ...single(p.name,p.price), productId: p.id }] });
  const products = await storeReport(db,admin,{ kind: "product" });
  expect(products.rows).toContainEqual([p.name,1,"350.00"]);
  expect((await storeReport(db,admin,{ kind: "unpaid" })).links).toContain("/bills/" + b.id);
  expect((await storeReport(db,admin,{ kind: "low" })).rows).toContainEqual([p.name,p.kind,p.stock - 1]);
  const outside = { ...admin, branchIds: [ids.kalyanpur] };
  expect((await storeReport(db,outside,{ kind: "day" })).rows).toEqual([]);
  await reverseBill(db,admin,b.id,"Order void",false, 0);
  expect((await storeReport(db,admin,{ kind: "unpaid" })).links).not.toContain("/bills/" + b.id);
  expect((await storeReport(db,admin,{ kind: "product" })).rows).toContainEqual([p.name,0,"0.00"]);
});

it("a test series does not open the rest of the batch", async () => {
  const p = (await catalogue(db)).items.find((p) => p.kind === "Test series")!;
  const student = (await studentContext(db,ids.student2))!;
  expect(student.batchIds).not.toContain(p.batchId);
  const b = await issueBill(db,admin,{ ...sale(), studentId: student.studentId, paid:p.price, lines:[{ ...single(p.name,p.price), productId:p.id }] });
  const access = (await studentContext(db,ids.student2))!;
  expect(access.batchIds).not.toContain(p.batchId);
  expect(access.testBatchIds).toContain(p.batchId);
  await reverseBill(db,admin,b.id,"Wrong test series",false, b.paid);
  expect((await studentContext(db,ids.student2))?.testBatchIds).not.toContain(p.batchId);
});

it("claims a normalized UPI reference only at settlement and releases it on reversal", async () => {
  const p = (await catalogue(db)).items.find(x => x.name === "Study Bag")!;
  const order = (utr: string) => placeOrder(db, null, { ...sale(), mode: "upi", address: "", utr, items: [{ id: p.id, price: p.price, qty: 1 }] });
  const a = await order("  TestOnly123 ");
  const b = await order("TESTONLY123");
  const bill = (await changeOrder(db, admin, a.id, "Paid"))!;
  expect(await changeOrder(db, admin, b.id, "Paid").catch(toActionError)).toMatchObject({ billId: bill.id, error: expect.stringMatching(/reference/i) });
  await reverseBill(db, admin, bill.id, "Return payment", false, bill.paid);
  expect(await changeOrder(db, admin, b.id, "Paid")).toMatchObject({ paid: p.price });
});

it("rejects stale bill reversals and stale New order cancellations", async () => {
  const b = await issueBill(db, admin, { ...sale(), lines: [single("Copies", 10000)] });
  await collectBalance(db, admin, b.id, b.paid, 9000, "cash");
  await expect(reverseBill(db, admin, b.id, "Old dialog", true, b.paid)).rejects.toThrow(/changed/i);
  expect(await billById(db, admin, b.id)).toMatchObject({ paid: 10000, reversedOn: null });
  const p = (await catalogue(db)).items.find(x => x.name === "Study Bag")!;
  const o = await placeOrder(db, null, { ...sale(), address: "", utr: "", items: [{ id: p.id, price: p.price, qty: 1 }] });
  await changeOrder(db, admin, o.id, "Paid");
  await expect(changeOrder(db, admin, o.id, "Cancelled", { expectedStatus: "New", reason: "Old form" })).rejects.toThrow(/changed/i);
  await changeOrder(db, admin, o.id, "Cancelled", { expectedStatus: "Paid", reason: "Return item" });
});

it("reserves the last item before UPI, binds the reference and expires abandoned holds", async () => {
  const stock = async () => (await catalogue(db)).items.find(x => x.name === "Study Bag")!;
  const p = await stock();
  const data = () => ({ ...sale(), address: "", mode: "upi" as const, utr: "", items: [{ id: p.id, price: p.price, qty: p.stock }] });
  const expired = await placeOrder(db, null, data(), "", new Date(Date.now() - 1800000));
  expect((await stock()).stock).toBe(p.stock);
  expect((await stock()).stock).toBe(p.stock);
  await expect(attachReference(db, expired.token, expired.number, "OLD123")).rejects.toThrow();
  const o = await placeOrder(db, null, data());
  expect(o.total).toBe(p.price * p.stock);
  await expect(placeOrder(db, null, data())).rejects.toThrow(/stock/i);
  await expect(changeOrder(db, admin, o.id, "Paid")).rejects.toThrow(/reference/i);
  await expect(attachReference(db, expired.token, o.number, "TEST123")).rejects.toThrow();
  await attachReference(db, o.token, o.number, "TEST123");
  await attachReference(db, o.token, o.number, "TEST123");
  await expect(attachReference(db, o.token, o.number, "OTHER123")).rejects.toThrow();
  expect((await stock()).stock).toBe(0);
  await changeOrder(db, admin, o.id, "Cancelled", { expectedStatus: "New", reason: "Not received" });
  expect((await stock()).stock).toBe(p.stock);
});

it("replays the original guest cart after staff link a student and change mode", async () => {
  const p = (await catalogue(db)).items.find(x => x.name === "Study Bag")!;
  const data = { ...sale(), address: "", utr: "", items: [{ id: p.id, price: p.price, qty: 1 }] };
  const o = await placeOrder(db, null, data);
  await changeOrder(db, admin, o.id, "Paid", { studentId: ids.stuDemo, mode: "bank" });
  expect((await placeOrder(db, null, data)).number).toBe(o.number);
  await expect(placeOrder(db, null, { ...data, mode: "upi" })).rejects.toThrow(/already used/);
  const ctx = (await studentContext(db, ids.student))!;
  await expect(placeOrder(db, { ctx, userId: ids.student }, data)).rejects.toThrow(/already used/);
});

it("includes signed store money once in live net and hourly bars", async () => {
  const snapshot = async () => {
    const { net, hourly } = await centreNow(db, admin);
    return [net, hourly.reduce((a, b) => a + b, 0)];
  };
  const start = await snapshot();
  const [fee] = await feeChoices(db, admin, ids.stuDemo);
  const b = await issueBill(db, admin, { ...sale(), lines: [fee, single("Workbook", 15000)], paid: fee.price + 15000 });
  expect(await snapshot()).toEqual(start.map(n => n + b.total));
  await reverseBill(db, admin, b.id, "Returned sale", false, b.paid);
  expect(await snapshot()).toEqual(start);
});

it("does not add a later buyer to a confirmed live sheet", async () => {
  const p = (await catalogue(db)).items.find(x => x.kind === "Live course")!;
  const id = await createRoom(db, admin, { batchId: p.batchId, title: "Before sale", source: "board" });
  await roomCommand(db, admin, id, { type: "end", recording: "" });
  await roomCommand(db, admin, id, { type: "confirm", present: [] });
  const room = await roomFor(db, admin, id);
  const sheet = async () => (await getSheet(db, admin, room.batchId, todayIST(), room.occurrenceId)).rows.map(r => r.studentId);
  expect(await sheet()).not.toContain(ids.stuDemo);
  const bill = await issueBill(db, admin, { ...sale(), paid: p.price, lines: [{ ...single(p.name, p.price), productId: p.id }] });
  expect(await sheet()).not.toContain(ids.stuDemo);
  await reverseBill(db, admin, bill.id, "Return course", false, bill.paid);
});

it("cannot book cash on a closed day", async () => {
  await closeCashDay(db, admin, { branchId: ids.geeta, date: todayIST(), countedPaise: await cash() });
  await expect(issueBill(db, admin, sale())).rejects.toThrow(/closed/);
});
