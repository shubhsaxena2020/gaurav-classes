import { beforeAll, expect, it } from "vitest";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { storeReport } from "@/server/store-reports";
import { calculate, financialYear, inWords, single } from "@/lib/store";
import { todayIST } from "@/lib/money";
import { makeScope } from "@/server/scope";
import { studentContext, viewerContext } from "@/server/access";
import { closeCashDay, getCashDay, getLedger } from "@/server/fees";
import { catalogue, feeChoices } from "@/server/store-products";
import { changeOrder, placeOrder, reverseBill, selectedOrders, trackOrder } from "@/server/store-orders";
import { billById, collectBalance, issueBill } from "@/server/store-bills";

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
  await reverseBill(db, admin, b.id, "Returned", true);
  await expect(reverseBill(db, admin, b.id, "Again", true)).rejects.toThrow();
  expect((await stock()).stock).toBe(p.stock);
  expect((await trackOrder(db, o.number, o.phone))?.status).toBe("Cancelled");
});

it("opens a digital batch after settlement and removes only that grant on cancellation", async () => {
  const product = (await catalogue(db)).items.find((p) => p.kind === "Recorded course")!;
  const batches = async () => (await studentContext(db, ids.student))!.batchIds;
  const original = await batches();
  const b = await issueBill(db, admin, { ...sale(), lines: [{ ...single(product.name, product.price), productId: product.id }] });
  expect(await batches()).toEqual(original);
  await collectBalance(db, admin, b.id, b.paid, b.total - b.paid, "upi");
  expect(await batches()).toContain(product.batchId);
  await reverseBill(db, admin, b.id, "Changed course", false);
  expect(await batches()).toEqual(original);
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
  await reverseBill(db, admin, b.id, "Full return", true);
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
  await reverseBill(db,admin,b.id,"Order void",false);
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
  await reverseBill(db,admin,b.id,"Wrong test series",false);
  expect((await studentContext(db,ids.student2))?.testBatchIds).not.toContain(p.batchId);
});

it("cannot book cash on a closed day", async () => {
  await closeCashDay(db, admin, { branchId: ids.geeta, date: todayIST(), countedPaise: await cash() });
  await expect(issueBill(db, admin, sale())).rejects.toThrow(/closed/);
});
