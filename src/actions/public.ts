"use server";

import { z } from "zod";
import { getDb } from "@/db";
import { clientIp } from "@/lib/auth";
import { toActionError, type ActionState } from "@/lib/action";
import { rateLimit } from "@/lib/rate-limit";
import { listPublicBranches, submitRegistration } from "@/server/admissions";

const Schema = z.object({
  branchId: z.string().uuid().optional(),
  batchId: z.string().default(""),
  name: z.string().trim().min(2, "Enter the student's name").max(80),
  phone: z.string().trim().min(1, "Enter a mobile number").max(20),
  guardianName: z.string().trim().max(80).default(""),
  guardianPhone: z.string().trim().max(20).default(""),
  className: z.string().trim().max(40).default(""),
  school: z.string().trim().max(120).default(""),
  message: z.string().trim().max(500).default(""),
});

/** Public admission request. Honeypot + per-IP rate limit; the request only becomes a student after an admin approves it. */
export async function requestAdmissionAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    if (String(fd.get("website") ?? "") !== "") return { ok: true, message: "sent" }; // bots fill the hidden field
    const ip = await clientIp();
    const rl = rateLimit(`register:${ip}`, 6, 60 * 60_000);
    if (!rl.ok) return { error: `Too many requests from this network. Please try again in ${Math.ceil(rl.retryAfterSec / 60)} minutes.` };
    const p = Schema.parse(Object.fromEntries([...fd.entries()].filter(([k, v]) => typeof v === "string" && !k.startsWith("$ACTION"))));
    const batchId = p.batchId && z.string().uuid().safeParse(p.batchId).success ? p.batchId : null;
    const db = await getDb();
    // One centre: the form does not ask for a branch; the server uses the only active one (a posted id is still checked by submitRegistration).
    const branchId = p.branchId ?? (await listPublicBranches(db))[0]?.id;
    if (!branchId) return { error: "Admission requests are closed right now. Please call the centre." };
    await submitRegistration(db, { ...p, branchId, batchId }, ip, true);
    return { ok: true, message: "sent" };
  } catch (e) {
    return toActionError(e);
  }
}
