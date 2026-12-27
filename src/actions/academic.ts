"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { toActionError, type ActionState } from "@/lib/action";
import { isRealDate, parseRupees } from "@/lib/money";
import { addSubject, createBatch, removeSubject, saveProgramme, setBatchActive, setProgrammeActive, updateBatch } from "@/server/academic";
import { DuplicatePhoneError, createStudent, enrolStudent, moveEnrolment, setEnrolmentStatus, setStudentActive, updateStudent } from "@/server/students";
import { approveRequest, rejectRequest } from "@/server/admissions";

const obj = (fd: FormData) => Object.fromEntries([...fd.entries()].filter(([k, v]) => typeof v === "string" && !k.startsWith("$ACTION")));
const uuid = z.string().uuid("Pick one");

// -- programmes and subjects ------------------------------------------------------------------
export async function saveProgrammeAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("programmes.manage");
    const p = z.object({ id: z.string().optional(), name: z.string().trim().min(2, "Enter the programme name").max(80), description: z.string().trim().max(300).default("") }).parse(obj(fd));
    await saveProgramme(await getDb(), scopeOf(u), { id: p.id || undefined, name: p.name, description: p.description }, await clientIp());
    revalidatePath("/programmes");
    return { ok: true, message: p.id ? "Programme saved." : "Programme added." };
  } catch (e) {
    return toActionError(e);
  }
}

export async function toggleProgrammeAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("programmes.manage");
    await setProgrammeActive(await getDb(), scopeOf(u), String(fd.get("id")), fd.get("active") === "1", await clientIp());
    revalidatePath("/programmes");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function addSubjectAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("programmes.manage");
    await addSubject(await getDb(), scopeOf(u), String(fd.get("programmeId")), String(fd.get("name") ?? ""), await clientIp());
    revalidatePath("/programmes");
    return { ok: true, message: "Subject added." };
  } catch (e) {
    return toActionError(e);
  }
}

export async function removeSubjectAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("programmes.manage");
    await removeSubject(await getDb(), scopeOf(u), String(fd.get("id")), await clientIp());
    revalidatePath("/programmes");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

// -- batches ----------------------------------------------------------------------------------
const BatchSchema = z.object({
  branchId: uuid,
  programmeId: uuid,
  name: z.string().trim().min(2, "Enter the batch name").max(80),
  timing: z.string().trim().max(120).default(""),
  startDate: z.string().trim().refine((v) => v === "" || isRealDate(v), "Pick a real date").default(""),
  endDate: z.string().trim().refine((v) => v === "" || isRealDate(v), "Pick a real date").default(""),
  capacity: z.coerce.number().int("Whole number").min(1, "At least 1").max(500, "At most 500"),
  feePlanId: z.string().default(""),
});

export async function saveBatchAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let dest = "/batches";
  try {
    const u = await requirePerm("batches.manage");
    const p = BatchSchema.parse(obj(fd));
    const input = {
      branchId: p.branchId,
      programmeId: p.programmeId,
      name: p.name,
      timing: p.timing,
      startDate: p.startDate || null,
      endDate: p.endDate || null,
      capacity: p.capacity,
      feePlanId: p.feePlanId && z.string().uuid().safeParse(p.feePlanId).success ? p.feePlanId : null,
      teacherIds: fd.getAll("teacherIds").map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x)),
    };
    const db = await getDb();
    const id = String(fd.get("id") ?? "");
    const ip = await clientIp();
    if (id) await updateBatch(db, scopeOf(u), id, input, ip);
    else {
      const row = await createBatch(db, scopeOf(u), input, ip);
      dest = `/batches/${row.id}`;
    }
    revalidatePath("/batches");
  } catch (e) {
    return toActionError(e);
  }
  redirect(dest);
}

export async function toggleBatchAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("batches.manage");
    await setBatchActive(await getDb(), scopeOf(u), String(fd.get("id")), fd.get("active") === "1", await clientIp());
    revalidatePath("/batches");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

// -- students ---------------------------------------------------------------------------------
const StudentSchema = z.object({
  branchId: uuid,
  name: z.string().trim().min(2, "Enter the student's name").max(80),
  phone: z.string().trim().min(1, "Enter a mobile number").max(20),
  guardianName: z.string().trim().max(80).default(""),
  guardianPhone: z.string().trim().max(20).default(""),
  className: z.string().trim().max(40).default(""),
  school: z.string().trim().max(120).default(""),
});

export async function saveStudentAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let dest = "/students";
  try {
    const u = await requirePerm("students.manage");
    const input = StudentSchema.parse(obj(fd));
    const db = await getDb();
    const id = String(fd.get("id") ?? "");
    const opts = { confirmDuplicate: fd.get("confirmDuplicate") === "1", ip: await clientIp() };
    if (id) {
      await updateStudent(db, scopeOf(u), id, input, opts);
      dest = `/students/${id}`;
    } else {
      const row = await createStudent(db, scopeOf(u), input, opts);
      dest = `/students/${row.id}?added=1`;
    }
    revalidatePath("/students");
    revalidatePath("/admissions");
  } catch (e) {
    if (e instanceof DuplicatePhoneError) return { error: e.message, data: { duplicates: e.matches } };
    return toActionError(e);
  }
  redirect(dest);
}

export async function toggleStudentAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("students.manage");
    await setStudentActive(await getDb(), scopeOf(u), String(fd.get("id")), fd.get("active") === "1", await clientIp());
    revalidatePath("/students");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function enrolAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("students.manage");
    const studentId = z.string().uuid("Pick a student").parse(fd.get("studentId"));
    const batchId = z.string().uuid("Pick a batch").parse(fd.get("batchId"));
    const feePlanId = String(fd.get("feePlanId") ?? "");
    let fee: { feePlanId: string; discountPaise: number; discountReason: string } | undefined;
    if (feePlanId) {
      const raw = String(fd.get("discount") ?? "").trim();
      const discountPaise = raw ? parseRupees(raw) : 0;
      if (discountPaise === null) return { error: "Enter the discount in rupees, for example 500.", fieldErrors: { discount: "Enter a number" } };
      fee = { feePlanId: z.string().uuid().parse(feePlanId), discountPaise, discountReason: String(fd.get("discountReason") ?? "") };
    }
    await enrolStudent(await getDb(), scopeOf(u), { studentId, batchId, fee }, await clientIp());
    revalidatePath("/students");
    revalidatePath("/batches");
    return { ok: true, message: "Enrolled." };
  } catch (e) {
    return toActionError(e);
  }
}

export async function moveEnrolmentAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("students.manage");
    const id = z.string().uuid();
    const input = z.object({ id, from: id, to: id }).parse(Object.fromEntries(fd));
    await moveEnrolment(await getDb(), scopeOf(u), input, await clientIp());
    for (const path of ["/students", "/batches", "/fees"]) revalidatePath(path, "layout");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function enrolmentStatusAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("students.manage");
    const status = z.enum(["active", "completed", "dropped"]).parse(fd.get("status"));
    await setEnrolmentStatus(await getDb(), scopeOf(u), String(fd.get("id")), status, await clientIp());
    revalidatePath("/students");
    revalidatePath("/batches");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

// -- admissions inbox -------------------------------------------------------------------------
export async function approveRequestAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("admissions.manage");
    const existing = String(fd.get("existingStudentId") ?? "");
    const res = await approveRequest(await getDb(), scopeOf(u), String(fd.get("id")), {
      existingStudentId: existing || undefined,
      confirmDuplicate: fd.get("confirmDuplicate") === "1",
      ip: await clientIp(),
    });
    revalidatePath("/admissions");
    revalidatePath("/students");
    return { ok: true, message: res.enrolmentId ? "Approved and enrolled." : "Approved.", data: { studentId: res.studentId } };
  } catch (e) {
    return toActionError(e);
  }
}

export async function rejectRequestAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("admissions.manage");
    await rejectRequest(await getDb(), scopeOf(u), String(fd.get("id")), String(fd.get("reason") ?? ""), await clientIp());
    revalidatePath("/admissions");
    return { ok: true, message: "Request rejected." };
  } catch (e) {
    return toActionError(e);
  }
}
