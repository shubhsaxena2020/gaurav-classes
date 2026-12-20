"use server";

/**
 * WP-12 server actions: the PERSON-driven side of uploads, import staging and memory. None of these are harness tools, so a model run cannot call
 * them; each one re-loads the caller's rights (dbAuthorityLoader) and goes through the same deterministic functions the tests cover.
 */
import { revalidatePath } from "next/cache";
import { getDb } from "@/db";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { toActionError, type ActionState } from "@/lib/action";
import { UserError } from "@/lib/errors";
import { dbAuthorityLoader } from "@/server/harness/runtime/authority";
import { checkSize, confirmUploadReview, correctUpload, saveUpload, stageMappedImport, tesseractEngine, type Mapping } from "@/server/harness/ingest";
import { deleteMyMemory, retireMemory } from "@/server/harness/memory";

async function authorityOf(perm: "assistant.use" | "imports.manage") {
  const u = await requirePerm(perm);
  const db = await getDb();
  const a = await dbAuthorityLoader(db)(u.id);
  if (!a) throw new UserError("Your account is not active.");
  return { u, db, a };
}

/** Reading text from pictures is off until the English language data is installed and the owner turns it on. */
const ocrOn = () => process.env.HARNESS_OCR_ENABLED === "1";

export async function uploadHarnessFileAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const { db, a } = await authorityOf("assistant.use");
    const file = fd.get("file");
    if (!(file instanceof File)) throw new UserError("Choose a file to upload.");
    const tooBig = checkSize(file.size); // declared size first: nothing is buffered for a file over the limit
    if (tooBig) throw new UserError(tooBig);
    const r = await saveUpload(db, a, { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()), ocr: ocrOn() ? tesseractEngine() : undefined, now: new Date(), ip: await clientIp() });
    if (!r.ok) throw new UserError(r.reason);
    revalidatePath("/harness");
    return { ok: true, message: r.upload.reused ? "You already uploaded this file." : "File received.", data: { id: r.upload.id, needsReview: r.upload.needsReview, warnings: r.upload.warnings } };
  } catch (e) {
    return toActionError(e);
  }
}

export async function correctUploadAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const { db, a } = await authorityOf("assistant.use");
    const id = String(fd.get("id") ?? "");
    const version = Number(fd.get("version"));
    const r = fd.get("confirm") === "1" ? await confirmUploadReview(db, a, id, version, new Date()) : await correctUpload(db, a, id, { expectedVersion: version, text: String(fd.get("text") ?? "") }, new Date());
    if (!r.ok) throw new UserError(r.reason ?? "That could not be saved.");
    return { ok: true, message: fd.get("confirm") === "1" ? "Marked as checked." : "Saved. Please check it again before using it." };
  } catch (e) {
    return toActionError(e);
  }
}

/** Stage an upload as a normal import review. Applying it is still the admin Confirm on the import page. */
export async function stageUploadImportAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const { u, db, a } = await authorityOf("imports.manage");
    let mapping: Mapping;
    try {
      mapping = JSON.parse(String(fd.get("mapping") ?? "{}")) as Mapping;
    } catch {
      throw new UserError("The column choices could not be read.");
    }
    const r = await stageMappedImport(db, scopeOf(u), a, { uploadId: String(fd.get("uploadId") ?? ""), kind: String(fd.get("kind") ?? ""), branchId: String(fd.get("branchId") ?? ""), mapping, now: new Date(), ip: await clientIp() });
    if (!r.ok) throw new UserError(r.reason);
    revalidatePath("/imports");
    return { ok: true, message: r.reused ? "This file was already staged." : "Staged for review. Nothing is imported until you confirm it.", data: { importId: r.importId } };
  } catch (e) {
    return toActionError(e);
  }
}

export async function forgetMemoryAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const { db, a } = await authorityOf("assistant.use");
    const id = String(fd.get("id") ?? "");
    if (id) {
      const r = await retireMemory(db, a, id, new Date(), await clientIp());
      if (!r.ok) throw new UserError(r.reason ?? "That item was not found.");
      return { ok: true, message: "Forgotten." };
    }
    const r = await deleteMyMemory(db, a, await clientIp());
    return { ok: r.ok, message: `Deleted ${r.deleted} saved item${r.deleted === 1 ? "" : "s"}.` };
  } catch (e) {
    return toActionError(e);
  }
}
