"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { toActionError, type ActionState } from "@/lib/action";
import { limitUser } from "@/lib/rate-limit";
import { validGstin } from "@/lib/gst";
import { updateBranch } from "@/server/branches";
import { createStaff, resetStaffPassword, setStaffActive, updateStaff } from "@/server/staff";

const BranchSchema = z.object({
  name: z.string().trim().min(2, "Enter the centre name").max(80),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,6}$/, "2-6 letters or digits"),
  address: z.string().trim().max(300).default(""),
  phone: z.string().trim().max(20).default(""),
  receiptPrefix: z.string().trim().toUpperCase().max(8).default(""),
  upiVpa: z.string().trim().max(80).regex(/^([a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9]{2,32})?$/, "Use the form name@bank").default(""),
  gstin: z.string().trim().toUpperCase().refine((v) => !v || validGstin(v), "Check the GSTIN format and checksum.").optional(),
  upiName: z.string().trim().max(80).default(""),
});

const obj = (fd: FormData) => Object.fromEntries([...fd.entries()].filter(([k, v]) => typeof v === "string" && !k.startsWith("$ACTION")));

/** The one centre's details (name, address, phone, receipt prefix, UPI). Owner only. There is no way to add a second branch from the app. */
export async function saveCentreAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("branches.manage");
    const input = BranchSchema.parse(obj(fd));
    const id = String(fd.get("id") ?? "");
    await updateBranch(await getDb(), scopeOf(u), id, input, await clientIp());
    revalidatePath("/centre");
    revalidatePath("/bills");
    revalidatePath("/fees/plans", "layout");
  } catch (e) {
    return toActionError(e);
  }
  redirect("/centre");
}

const StaffSchema = z.object({
  name: z.string().trim().min(2, "Enter the full name").max(80),
  role: z.enum(["branch_admin", "teacher"]),
  phone: z.string().trim().min(1, "Enter a mobile number"),
  email: z.string().trim().max(120).default(""),
  password: z.string().max(200).optional(),
});

export async function saveStaffAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("staff.manage");
    limitUser("credentials", u.id, "staff changes");
    const parsed = StaffSchema.parse(obj(fd));
    const branchIds = fd.getAll("branchIds").map(String);
    if (parsed.email && !z.string().email().safeParse(parsed.email).success) {
      return { error: "Please fix the highlighted fields.", fieldErrors: { email: "Enter a valid email" } };
    }
    const db = await getDb();
    const id = String(fd.get("id") ?? "");
    const ip = await clientIp();
    if (id) await updateStaff(db, scopeOf(u), id, { ...parsed, branchIds }, ip);
    else await createStaff(db, scopeOf(u), { ...parsed, branchIds }, ip);
    revalidatePath("/staff");
  } catch (e) {
    return toActionError(e);
  }
  redirect("/staff");
}

export async function toggleStaffAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("staff.manage");
    await setStaffActive(await getDb(), scopeOf(u), String(fd.get("id")), fd.get("active") === "1", await clientIp());
    revalidatePath("/staff");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function resetPasswordAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("staff.manage");
    limitUser("credentials", u.id, "password resets");
    await resetStaffPassword(await getDb(), scopeOf(u), String(fd.get("id")), String(fd.get("password") ?? ""), await clientIp());
    revalidatePath("/staff");
    return { ok: true, message: "Password updated. The person was signed out everywhere." };
  } catch (e) {
    return toActionError(e);
  }
}
