import { randomUUID } from "node:crypto";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { unzipSync } from "fflate";
import { PDFDocument, StandardFonts } from "pdf-lib";
import type { DB } from "@/db";
import { agentWork } from "@/db/schema";
import { UserError } from "@/lib/errors";
import { sniffNoteFile } from "@/lib/file-sniff";
import { getLibrary, readableItem } from "../../content";
import { branchCond, type Scope } from "../../scope";
import { readDemoFile, storeFor } from "../../storage";
import { MAX_CENTRE_SOURCE_BYTES, MAX_CENTRE_SOURCE_DOCS, MAX_SOURCE_BYTES, MAX_SOURCE_CHARS, MAX_UPLOADS_PER_USER_HOUR, NO_TEXT_MESSAGE } from "../testgen/bank";
import { extractPdfText, joinPages } from "../testgen/extract";
import { assertAiSwitches } from "./call";
import type { ToolCtx } from "./tools";

type Attachment = { name: string; size: number; kind: "pdf" | "txt" | "docx"; text: string; pdf?: string };
const cutoff = () => new Date(Date.now() - 3600_000);
const kind = "assistant_file";
// Generated downloads share the chat lifetime, but are not one-hour input attachments.
const uploads = and(eq(agentWork.kind, kind), eq(agentWork.ref, sql`${agentWork.id}::text`));
const decode = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);

function wordText(bytes: Buffer) {
  if (bytes.readUInt32LE(0) !== 0x04034b50) throw new Error();
  let found = false;
  const files = unzipSync(bytes, { filter: entry => {
    if (entry.name !== "word/document.xml") return false;
    if (found || !entry.originalSize || entry.originalSize > 4 * MAX_SOURCE_BYTES) throw new Error();
    found = true;
    return true;
  } });
  if (!files["word/document.xml"]) throw new Error();
  const xml = decode(files["word/document.xml"]);
  if (!xml.includes("<w:document") || /<!DOCTYPE/i.test(xml)) throw new Error();
  return xml.replace(/<w:(?:tab|br)\b[^>]*>/g, " ").replace(/<\/w:p>/g, "\n").replace(/<[^>]*>/g, "")
    .replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&amp;", "&");
}

async function pdfText(bytes: Buffer) {
  if (bytes.length > MAX_SOURCE_BYTES || sniffNoteFile(bytes) !== "pdf") throw new UserError("Choose a PDF up to 3 MB.");
  const data = await extractPdfText(bytes);
  if (!data.textPages) throw new UserError(NO_TEXT_MESSAGE);
  return joinPages(data.pages).slice(0, MAX_SOURCE_CHARS);
}

export async function parseAttachment(file: File): Promise<Attachment> {
  if (!file.size || file.size > MAX_SOURCE_BYTES) throw new UserError("Choose a non-empty file up to 3 MB.");
  const name = file.name.split(/[\\/]/).pop()!.replace(/[\x00-\x1f]/g, "").slice(-120);
  const bytes = Buffer.from(await file.arrayBuffer());
  const detected = sniffNoteFile(bytes);
  if (detected && detected !== "pdf") throw new UserError("Images need text recognition. Please use a text PDF, DOCX or TXT.");
  try {
    const ext = name.split(".").pop()?.toLowerCase();
    if (ext === "pdf" && detected === "pdf") return { name, size: file.size, kind: "pdf", text: await pdfText(bytes), pdf: bytes.toString("base64") };
    if (detected || (ext !== "txt" && ext !== "docx")) throw new Error();
    const text = (ext === "docx" ? wordText(bytes) : decode(bytes)).trim();
    if (!text || /[\x00-\x08\x0e-\x1f]/.test(text)) throw new Error();
    if (text.length > MAX_SOURCE_CHARS) throw new UserError("Please split the document into shorter sections.");
    return { name, size: file.size, kind: ext, text };
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new UserError("I could not read this file. Use a text PDF, DOCX or UTF-8 TXT file.");
  }
}

export async function saveAttachment(db: DB, scope: Scope, file: File) {
  const branchId = await assertAiSwitches(db, scope, "assistant");
  const data = await parseAttachment(file);
  const id = randomUUID();
  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gc-assistant-uploads'))`);
    await tx.delete(agentWork).where(and(uploads, lt(agentWork.createdAt, cutoff())));
    const [used] = await tx.select({
      count: sql<number>`count(*)::int`,
      mine: sql<number>`count(*) filter (where user_id = ${scope.userId})::int`,
      bytes: sql<number>`coalesce(sum((data->>'size')::int),0)::int`,
    }).from(agentWork).where(uploads);
    if (used.mine >= MAX_UPLOADS_PER_USER_HOUR || used.count >= MAX_CENTRE_SOURCE_DOCS || used.bytes + data.size > MAX_CENTRE_SOURCE_BYTES)
      throw new UserError("The upload allowance is full. Try again in an hour.");
    await tx.insert(agentWork).values({ id, ref: id, kind, branchId, userId: scope.userId, data });
  });
  return { id, name: data.name, size: data.size, kind: data.kind };
}

export async function attachment(db: DB, scope: Scope, id: string): Promise<Attachment> {
  const [row] = await db.select({ data: agentWork.data }).from(agentWork).where(and(
    eq(agentWork.id, id), eq(agentWork.userId, scope.userId), uploads,
    branchCond(scope, agentWork.branchId), gt(agentWork.createdAt, cutoff())));
  if (!row) throw new UserError("This file is unavailable or expired. Please attach it again.");
  return row.data as Attachment;
}

export async function paperMaterial(ctx: ToolCtx, batchId: string, title?: string) {
  const parts: string[] = [];
  for (const id of ctx.attachments ?? []) parts.push((await attachment(ctx.db, ctx.scope, id)).text);
  if (title) {
    const { chapters } = await getLibrary(ctx.db, ctx.scope, batchId);
    const matches = chapters.flatMap(c => c.items).filter(i => ["notes", "dpp"].includes(i.type) && i.title.toLowerCase().includes(title.toLowerCase()));
    if (matches.length !== 1) throw new UserError("Choose one saved PDF by its full title. Available material: " + chapters.flatMap(c => c.items.map(i => i.title)).slice(0, 10).join(", "));
    const { userId: id, userName: name, role, branchIds } = ctx.scope;
    const read = await readableItem(ctx.db, { id, name, role, branchIds }, ctx.scope, matches[0].id);
    if (!read || read.item.batchId !== batchId || read.item.sizeBytes > MAX_SOURCE_BYTES) throw new UserError("This material cannot be read.");
    const { storageKind, storageRef } = read.item;
    let bytes: Buffer | undefined;
    if (storageKind === "demo") bytes = readDemoFile(storageRef)?.bytes;
    else {
      const url = await storeFor(storageKind).signedGetUrl(storageRef, { userId: id, disposition: "inline", filename: "material.pdf" });
      const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15000), cache: "no-store" });
      if (res.ok && Number(res.headers.get("content-length")) <= MAX_SOURCE_BYTES) bytes = Buffer.from(await res.arrayBuffer());
    }
    if (!bytes) throw new UserError("The saved PDF could not be opened. Attach the file instead.");
    parts.push(await pdfText(bytes));
  }
  return parts.map(s => s.slice(0, Math.floor(12000 / parts.length))).join("\n");
}

// The content library accepts PDFs. Preserve uploaded PDFs, render text-only documents with wrapping and page breaks.
export async function notesPdf(title: string, text: string) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const clean = (s: string) => s.replaceAll("₹", "Rs. ").replaceAll("→", "->").replaceAll("−", "-").replaceAll("≤", "<=").replaceAll("≥", ">=");
  let page = doc.addPage([595, 842]);
  let y = 790;
  try {
    for (const [index, paragraph] of [title, ...text.split(/\r?\n/)].entries()) {
      const face = index === 0 ? bold : font;
      const size = index === 0 ? 16 : 11;
      let line = "";
      const print = () => {
        if (y < 54) { page = doc.addPage([595, 842]); y = 790; }
        page.drawText(line, { x: 48, y, font: face, size });
        y -= index === 0 ? 25 : 16;
        line = "";
      };
      for (const word of clean(paragraph).split(/\s+/)) {
        if (word.length > 200 || face.widthOfTextAtSize(word, size) > 495) throw new Error();
        if (face.widthOfTextAtSize(line + " " + word, size) > 495) print();
        line += (line ? " " : "") + word;
      }
      print();
      y -= 4;
      if (doc.getPageCount() > 120) throw new Error();
    }
    return Buffer.from(await doc.save());
  } catch {
    throw new UserError("This text cannot be laid out safely. Please attach a PDF with the original formatting.");
  }
}
