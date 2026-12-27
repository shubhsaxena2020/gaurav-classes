"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db";
import { clientIp, getUser, requirePerm, scopeOf } from "@/lib/auth";
import { requireFamily } from "@/lib/family";
import { formObject, toActionError, type ActionState, UserError } from "@/lib/action";
import { enforceLimit, limitUser } from "@/lib/rate-limit";
import { formatINR, parseRupees } from "@/lib/money";
import { kinds, modeSchema, statuses } from "@/lib/store";
import { customers, feeChoices, saveProduct } from "@/server/store-products";
import { collectBalance, issueBill } from "@/server/store-bills";
import { holdMs } from "@/server/store-products";
import { attachReference, changeOrder, checkoutSchema, placeOrder, reverseBill, trackOrder } from "@/server/store-orders";

function problem(error: unknown) {
  if (error instanceof z.ZodError) return { error: "Check " + error.issues[0].path.join(" ") + ". " + error.issues[0].message };
  return toActionError(error);
}

export async function checkout(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const f = formObject(fd);
    if (f.website) return { error: "Unable to place order." };
    const u = await getUser();
    const family = u && (u.role === "student" || u.role === "parent") ? await requireFamily("/shop") : null;
    const ctx = family?.ctx;
    if ((u && !ctx) || (ctx?.studentId ?? "") !== f.viewer) throw new UserError("Your login changed. Reload the catalogue.");
    if (f.method === "delivery" && !f.address?.trim()) throw new UserError("Enter a delivery address.");
    const input = checkoutSchema.parse({
      token: f.token, name: ctx?.name ?? f.name, phone: ctx?.phone ?? f.phone,
      mode: f.mode, utr: "", address: f.method === "delivery" ? f.address : "", items: JSON.parse(f.items),
    });
    const ip = await clientIp();
    enforceLimit(u ? "store:user:" + u.id : "store:guest:" + ip, 6, 3600000, "orders");
    const o = await placeOrder(await getDb(), ctx && u ? { ctx, userId: u.id } : null, input, ip);
    revalidatePath("/orders");
    if (input.mode === "upi" && o.status === "New" && !o.utr) {
      const expires = +o.createdAt + holdMs;
      if (expires <= Date.now()) throw new UserError("Reservation expired. Reload the store.");
      return { ok: true, message: o.number, data: { total: o.total, number: o.number, expires, token: input.token } };
    }
    return { ok: true, message: o.number };
  } catch (e) { return problem(e); }
}

export async function submitReference(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const f = formObject(fd);
    enforceLimit("store:reference:" + await clientIp(), 30, 600000, "references");
    const number = await attachReference(await getDb(), f.token, f.number, f.utr || "");
    revalidatePath("/orders");
    return { ok: true, message: number };
  } catch (e) { return problem(e); }
}

export async function track(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const f = formObject(fd);
    if (f.website) return { error: "No match." };
    enforceLimit("track:" + await clientIp(), 20, 600000, "lookups");
    const o = await trackOrder(await getDb(), f.number, f.phone);
    return o ? { ok: true, message: [o.number, o.status, formatINR(o.total)].join(" · ") } : { error: "Check your order number and phone." };
  } catch (e) { return problem(e); }
}

export async function searchCustomers(query: string) {
  const u = await requirePerm("store.manage");
  return customers(await getDb(), scopeOf(u), z.string().max(80).parse(query));
}

export async function studentFees(id: string) {
  const u = await requirePerm("store.manage");
  return feeChoices(await getDb(), scopeOf(u), z.uuid().parse(id));
}

export async function productAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("store.manage");
    const f = formObject(fd);
    const file = fd.get("photo");
    let photo = f.clear ? "" : undefined;
    if (file instanceof File && file.size) {
      limitUser("uploads", u.id);
      if (file.size > 350000) throw new UserError("Pick an image smaller than 350 KB.");
      const bytes = Buffer.from(await file.arrayBuffer());
      const magic = bytes.toString("hex", 0, 8);
      const type = magic === "89504e470d0a1a0a" ? "png" : magic.startsWith("ffd8ff") ? "jpeg" : null;
      if (!type) throw new UserError("Choose a JPEG or PNG.");
      photo = "data:image/" + type + ";base64," + bytes.toString("base64");
    }
    await saveProduct(await getDb(), scopeOf(u), {
      id: f.id || undefined, kind: z.enum(kinds).parse(f.kind), name: f.name, price: parseRupees(f.price) ?? -1, mrp: parseRupees(f.mrp || f.price) ?? -1,
      stock: Number(f.stock || 0), originalStock: Number(f.originalStock), batchId: f.batchId || null, active: !!f.active, photo,
    }, await clientIp());
    revalidatePath("/products");
    revalidatePath("/store");
  } catch (e) { return problem(e); }
  redirect("/products");
}

export async function submitBill(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("store.manage");
    const bill = await issueBill(await getDb(), scopeOf(u), JSON.parse(String(fd.get("draft"))), await clientIp());
    revalidatePath("/bills");
    redirect("/bills/" + bill.id);
  } catch (e) { return problem(e); }
}

export async function updateOrder(fd: FormData) {
  try {
    const u = await requirePerm("store.manage");
    const f = formObject(fd);
    await changeOrder(await getDb(), scopeOf(u), f.id, z.enum(statuses).parse(f.status), {
      mode: f.mode ? modeSchema.parse(f.mode) : undefined, studentId: f.studentId, reason: f.reason,
      expectedStatus: f.expectedStatus ? z.enum(statuses).parse(f.expectedStatus) : undefined,
    }, await clientIp());
    revalidatePath("/orders/" + f.id);
    revalidatePath("/orders");
    return { ok: true, message: "Order updated" };
  } catch (e) { return problem(e); }
}

export async function updateBill(fd: FormData) {
  try {
    const u = await requirePerm("store.manage");
    const f = formObject(fd);
    const db = await getDb();
    const id = z.uuid().parse(f.id);
    if (f.task === "collect") await collectBalance(db, scopeOf(u), id, Number(f.paid), parseRupees(f.amount) ?? 0, modeSchema.parse(f.mode), await clientIp());
    else await reverseBill(db, scopeOf(u), id, f.reason, f.task === "credit", Number(f.paid), await clientIp());
    revalidatePath("/bills/" + id);
    revalidatePath("/bills");
    return { ok: true, message: "Bill updated" };
  } catch (e) { return problem(e); }
}
