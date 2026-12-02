"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { toActionError, type ActionState } from "@/lib/action";
import { UserError } from "@/lib/errors";
import { IMPORT_MAX_BYTES, cancelImport, confirmImport, createImport, getImport, remainingRows, runImportFor } from "@/server/imports";
import { kickDrain } from "@/server/kick";

/** Step 1 and 2: read, check and stage the file, then show the dry-run report. */
export async function uploadImportAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let dest = "/imports";
  try {
    const u = await requirePerm("imports.manage");
    const file = fd.get("file");
    if (!(file instanceof File) || file.size === 0) throw new UserError("Choose a CSV file to upload.");
    if (file.size > IMPORT_MAX_BYTES) throw new UserError(`The file is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is ${IMPORT_MAX_BYTES / 1024 / 1024} MB; split it into smaller files.`);
    const r = await createImport(await getDb(), scopeOf(u), { kind: String(fd.get("kind") ?? ""), branchId: String(fd.get("branchId") ?? ""), fileName: file.name, bytes: new Uint8Array(await file.arrayBuffer()), ip: await clientIp() });
    revalidatePath("/imports");
    dest = `/imports/${r.id}`;
  } catch (e) {
    return toActionError(e);
  }
  redirect(dest);
}

export async function confirmImportAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("imports.manage");
    const id = String(fd.get("id") ?? "");
    await confirmImport(await getDb(), scopeOf(u), id, await clientIp());
    // The page drives the first chunks itself; this makes sure the queue also picks the job up if the browser is closed.
    kickDrain({ always: true });
    revalidatePath(`/imports/${id}`);
    revalidatePath("/imports");
    return { ok: true, message: "Import started." };
  } catch (e) {
    return toActionError(e);
  }
}

export async function cancelImportAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("imports.manage");
    const id = String(fd.get("id") ?? "");
    await cancelImport(await getDb(), scopeOf(u), id, await clientIp());
    revalidatePath("/imports");
  } catch (e) {
    return toActionError(e);
  }
  redirect("/imports");
}

export type Progress = { status: string; remaining: number; toApply: number };

/** Called repeatedly by the progress bar: applies chunks for a few seconds (the job queue is the safety net if the page is closed) and reports where it is. */
export async function advanceImportAction(id: string): Promise<Progress | { error: string }> {
  try {
    const u = await requirePerm("imports.manage");
    const db = await getDb();
    const scope = scopeOf(u);
    const job = await getImport(db, scope, id);
    if (!job) return { error: "Import not found." };
    if (job.status === "running") await runImportFor(db, id, 6000);
    const after = (await getImport(db, scope, id))!;
    return { status: after.status, remaining: after.status === "running" ? await remainingRows(db, id) : 0, toApply: after.toApply };
  } catch (e) {
    return { error: toActionError(e).error ?? "Something went wrong." };
  }
}
