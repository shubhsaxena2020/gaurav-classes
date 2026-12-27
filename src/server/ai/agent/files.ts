import { randomUUID } from "node:crypto";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { csv, decode, office, type Part } from "./attachment-office";
import { photo, readPictures } from "./attachment-vision";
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

export type Attachment = { name: string; size: number; kind: "pdf" | "txt" | "docx" | "xlsx" | "pptx" | "csv" | "image"; text: string; pdf?: string; image?: string; parts?: Part[] };
const cutoff = () => new Date(Date.now() - 3600_000);
const kind = "assistant_file";
export const ATTACHMENT_BYTES = 5 * 1024 * 1024;
// Generated downloads share the chat lifetime, but are not one-hour input attachments.
const uploads = and(eq(agentWork.kind, kind), eq(agentWork.ref, sql`${agentWork.id}::text`));

async function pdfText(bytes: Buffer) {
  if (bytes.length > MAX_SOURCE_BYTES || sniffNoteFile(bytes) !== "pdf") throw new UserError("Choose a PDF up to 3 MB.");
  const data = await extractPdfText(bytes);
  if (!data.textPages) throw new UserError(NO_TEXT_MESSAGE);
  return joinPages(data.pages).slice(0, MAX_SOURCE_CHARS);
}

export async function parseAttachment(file: File): Promise<Attachment> {
  if (!file.size || file.size > ATTACHMENT_BYTES) throw new UserError("Choose a non-empty file up to 5 MB.");
  const name = file.name.split(/[\\/]/).pop()!.replace(/[\x00-\x1f]/g, "").slice(-120);
  const bytes = Buffer.from(await file.arrayBuffer());
  const detected = sniffNoteFile(bytes);
  const base = { name, size: file.size };
  try {
    if (detected === "pdf") {
      const data = await extractPdfText(bytes, { hardMaxPages: 120, maxPages: 120, maxChars: MAX_SOURCE_CHARS, timeoutMs: 20000 });
      if (data.truncated || data.pages.join("").length > MAX_SOURCE_CHARS) throw new UserError("Please split this long PDF into shorter files.");
      const parts = data.pages.map((text, i) => ({ label: "Page " + (i + 1), text }));
      return { ...base, kind: "pdf", parts, text: data.pages.join("\n"), pdf: bytes.toString("base64") };
    }
    if (detected || (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP")) {
      const image = await photo(bytes);
      return { ...base, kind: "image", text: "", parts: [{ label: "Photo 1", text: "" }], image: image.toString("base64") };
    }
    if (bytes.subarray(0, 4).toString("hex") === "504b0304") {
      const doc = office(bytes);
      const text = doc.parts.map(p => p.text).join("\n").trim();
      if (!text) throw new Error();
      if (text.length > MAX_SOURCE_CHARS) throw new UserError("Please split the document into shorter sections.");
      const { retainExample } = await import("./documents/workbook");
      return { ...base, ...doc, text, ...retainExample(doc.kind, bytes) };
    }
    const text = decode(bytes).trim();
    if (!text || /[\x00-\x08\x0e-\x1f]/.test(text)) throw new Error();
    if (text.length > MAX_SOURCE_CHARS) throw new UserError("Please split the document into shorter sections.");
    const lines = text.split(/\r?\n/, 2);
    const sep = [",", ";", "\t"].find(c => lines.length === 2 && lines.every(l => l.includes(c)));
    if (sep || /\.csv$/i.test(name)) return { ...base, kind: "csv", text, parts: [csv(text, sep)] };
    if (!/\.txt$/i.test(name)) throw new Error();
    return { ...base, kind: "txt", text };
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new UserError("I couldn’t read this file. Check for damage, a password or macros, then export a clean copy.");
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
  for (const id of ctx.attachments ?? []) {
    const file = await attachment(ctx.db, ctx.scope, id);
    if (file.parts && (file.pdf || file.image) && file.parts.some(p => !p.text)) {
      await readPictures(ctx, file, file.parts);
      const read = file.parts.filter(p => p.picture);
      if (read.length) ctx.emit?.({ type: "card", card: { type: "result", title: "Check the text read from " + file.name,
        text: read.map(p => p.label + "\n" + p.text).join("\n") } });
      file.text = file.parts.map(p => p.text).join("\n");
      if (!file.text.trim()) throw new UserError("I couldn’t read the scan. Attach a clear photo of one page.");
    }
    parts.push(file.text);
  }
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
