import { createHash } from "node:crypto";
import { and, desc, eq, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { aiBankQuestions, aiSourceDocs } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { sniffNoteFile } from "@/lib/file-sniff";
import { isUuid } from "../../access";
import { assertLiveBranch } from "../../live-branch";
import { branchCond, type Scope } from "../../scope";
import { newFileKey, storeFor, uploadStore } from "../../storage";
import { extractPdfText, joinPages, PdfLimitError } from "./extract";
import { fingerprintOf, parsePaperText } from "./paper-parse";

export const MAX_SOURCE_BYTES = 3 * 1024 * 1024;
export const MAX_SOURCE_PAGES = 120;
export const MAX_SOURCE_CHARS = 250_000;
export const NO_TEXT_MESSAGE = "This PDF has no text layer (it looks like scanned images), so nothing could be read from it. Upload a text PDF, or paste the questions as text. OCR is not run, and no questions were made up.";
/** Storage and rate budgets for the whole centre: a source library cannot grow without bound, and one account cannot flood it. */
export const MAX_UPLOADS_PER_USER_HOUR = 20;
export const MAX_CENTRE_SOURCE_BYTES = 300 * 1024 * 1024;
export const MAX_CENTRE_SOURCE_DOCS = 600;
const STAFF = ["super_admin", "branch_admin", "teacher"];

export type SourceInput = { branchId: string; title: string; kind?: "past_paper" | "notes" | "web"; exam?: string; year?: number | null; subjectName?: string; file?: { bytes: Buffer; name: string }; text?: string; sourceUrl?: string };
export type SourceResult = { id: string; status: "ready" | "no_text" | "no_questions" | "failed"; pageCount: number; textPages: number; questionsFound: number; added: number; duplicates: number; message: string };

const fp = (body: string, options: string[]) => createHash("sha1").update(fingerprintOf(body, options)).digest("hex");

/** Throws when the upload would exceed the per-user rate or the centre's storage and document budgets. Call it under the source-budget advisory lock to make it atomic with the insert. */
async function assertSourceBudget(db: DB, userId: string, addBytes: number, isFile: boolean, now: Date) {
  if (isFile) {
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(aiSourceDocs).where(and(eq(aiSourceDocs.createdBy, userId), isNotNull(aiSourceDocs.createdBy), gte(aiSourceDocs.createdAt, new Date(now.getTime() - 3600_000)), sql`${aiSourceDocs.filename} <> ''`));
    if (n >= MAX_UPLOADS_PER_USER_HOUR) throw new UserError(`You have uploaded ${MAX_UPLOADS_PER_USER_HOUR} documents this hour. Please try again later.`);
  }
  const [t] = await db.select({ docs: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(${aiSourceDocs.sizeBytes}), 0)::bigint::float8` }).from(aiSourceDocs).where(isNull(aiSourceDocs.deletedAt));
  if (t.docs >= MAX_CENTRE_SOURCE_DOCS) throw new UserError(`The paper bank is full (${MAX_CENTRE_SOURCE_DOCS} documents). Remove papers you no longer need, then upload again.`);
  if (Number(t.bytes) + addBytes > MAX_CENTRE_SOURCE_BYTES) throw new UserError("The paper bank has used its storage allowance. Remove papers you no longer need, then upload again.");
}

/** Adds a past paper / notes file (PDF with a text layer) or pasted text to the generator's library and indexes its questions. */
export async function addSourceDocument(db: DB, scope: Scope, input: SourceInput, ip = ""): Promise<SourceResult> {
  if (!STAFF.includes(scope.role)) throw new AuthzError();
  await assertLiveBranch(db, scope, input.branchId);
  const title = input.title.trim().slice(0, 160);
  if (title.length < 2) throw new UserError("Give the document a title.");
  const year = input.year && Number.isInteger(input.year) && input.year >= 1990 && input.year <= 2100 ? input.year : null;
  const now = new Date();
  let pages: string[] = [];
  let pageCount = 0;
  let textPages = 0;
  let truncated = false;
  let filename = "";
  let size = 0;
  let storageKey = "";
  let fileBytes: Buffer | null = null;
  if (input.file) {
    const { bytes, name } = input.file;
    if (!bytes.length) throw new UserError("Choose a file.");
    if (bytes.length > MAX_SOURCE_BYTES) throw new UserError(`The file is larger than ${MAX_SOURCE_BYTES / 1024 / 1024} MB.`);
    const kind = sniffNoteFile(bytes);
    if (kind !== "pdf") throw new UserError(kind ? "Images are not read (there is no OCR). Upload a PDF that has a text layer, or paste the text." : "Only PDF files are accepted.");
    filename = name.trim().slice(0, 120);
    size = bytes.length;
    await assertSourceBudget(db, scope.userId, size, true, now); // cheap early refusal, before any parsing; repeated atomically below
    try {
      const t = await extractPdfText(new Uint8Array(bytes), { hardMaxPages: 600, maxPages: MAX_SOURCE_PAGES, maxChars: MAX_SOURCE_CHARS, timeoutMs: 20_000 });
      pages = t.pages;
      pageCount = t.pageCount;
      textPages = t.textPages;
      truncated = t.truncated;
    } catch (e) {
      if (e instanceof PdfLimitError) throw e;
      throw new UserError("This PDF could not be opened. It may be damaged or password-protected.");
    }
    storageKey = newFileKey(input.branchId, "pdf").replace(/^batch\//, "paper-sources/");
    fileBytes = bytes;
  } else {
    const t = (input.text ?? "").trim().slice(0, MAX_SOURCE_CHARS);
    if (t.length < 40) throw new UserError("Paste the paper text (at least a few questions).");
    pages = [t];
    pageCount = 1;
    textPages = 1;
  }
  const text = joinPages(pages).slice(0, MAX_SOURCE_CHARS);
  const parsed = textPages === 0 ? [] : parsePaperText(text);
  const status: SourceResult["status"] = textPages === 0 ? "no_text" : parsed.length === 0 ? "no_questions" : "ready";
  // The document row and its question index are written together, with the budgets re-checked under a lock, so a failure never leaves a half-indexed source.
  const { doc, found, added } = await db.transaction(async (tx) => {
    const x = tx as unknown as DB;
    await x.execute(sql`select pg_advisory_xact_lock(hashtext('gc-ai-source-budget'))`);
    await assertSourceBudget(x, scope.userId, size, !!input.file, now);
    const [d] = await x
      .insert(aiSourceDocs)
      .values({ branchId: input.branchId, title, kind: input.kind ?? "past_paper", exam: (input.exam ?? "").trim().slice(0, 80), year, subjectName: (input.subjectName ?? "").trim().slice(0, 80), filename, sourceUrl: (input.sourceUrl ?? "").slice(0, 500), storageKind: "", storageKey: "", sizeBytes: size, pageCount, textPages, status, text: status === "ready" ? text : "", createdBy: scope.userId })
      .returning();
    let n = 0;
    if (parsed.length) {
      const rows = parsed.map((q) => ({ branchId: input.branchId, sourceDocId: d.id, exam: d.exam, year: d.year, subjectName: d.subjectName, topic: q.section.slice(0, 120), difficulty: "medium", body: q.body.slice(0, 1500), options: q.options.slice(0, 6).map((o) => o.slice(0, 300)), answerIndex: q.answerIndex, page: q.page, fingerprint: fp(q.body, q.options) }));
      n = (await x.insert(aiBankQuestions).values(rows).onConflictDoNothing().returning({ id: aiBankQuestions.id })).length;
    }
    return { doc: d, found: parsed.length, added: n };
  });
  if (fileBytes) {
    // The stored file is only the original for download; the text is what the generator uses, so a missing file store never blocks it.
    try {
      const store = uploadStore();
      await store.put(storageKey, fileBytes, "application/pdf");
      await db.update(aiSourceDocs).set({ storageKind: store.kind, storageKey }).where(eq(aiSourceDocs.id, doc.id));
    } catch {
      /* no file kept */
    }
  }
  const unread = pageCount - pages.length;
  const message =
    status === "no_text"
      ? NO_TEXT_MESSAGE
      : status === "no_questions"
        ? `Read ${textPages} of ${pageCount} page(s), but no numbered multiple-choice questions were recognised. This document cannot be used as a style example for generated tests: the generator only learns from recognised questions. Upload the paper with numbered questions and options, or paste the questions as text.`
        : `Read ${textPages} of ${pageCount} page(s). ${found} question(s) recognised, ${added} new${found - added ? `, ${found - added} already in the bank` : ""}.${pages.length - textPages > 0 ? ` ${pages.length - textPages} page(s) had no text layer and were skipped.` : ""}${unread > 0 || truncated ? ` Only the first ${pages.length} page(s) were read (limit ${MAX_SOURCE_PAGES} pages or about ${Math.round(MAX_SOURCE_CHARS / 1000)}k characters).` : ""}`;
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: input.branchId, action: "ai.source_add", entity: "ai_source_doc", entityId: doc.id, details: { status, pageCount, textPages, found, added }, ip });
  return { id: doc.id, status, pageCount, textPages, questionsFound: found, added, duplicates: found - added, message };
}

export type SourceRow = { id: string; title: string; kind: string; exam: string; year: number | null; subjectName: string; status: string; pageCount: number; textPages: number; sourceUrl: string; questions: number; createdAt: Date; branchId: string };

export async function listSourceDocs(db: DB, scope: Scope): Promise<SourceRow[]> {
  const rows = await db
    .select({ d: aiSourceDocs, questions: sql<number>`(select count(*)::int from ${aiBankQuestions} q where q.source_doc_id = ${aiSourceDocs.id})` })
    .from(aiSourceDocs)
    .where(and(isNull(aiSourceDocs.deletedAt), branchCond(scope, aiSourceDocs.branchId)))
    .orderBy(desc(aiSourceDocs.createdAt))
    .limit(200);
  return rows.map((r) => ({ id: r.d.id, title: r.d.title, kind: r.d.kind, exam: r.d.exam, year: r.d.year, subjectName: r.d.subjectName, status: r.d.status, pageCount: r.d.pageCount, textPages: r.d.textPages, sourceUrl: r.d.sourceUrl, questions: r.questions, createdAt: r.d.createdAt, branchId: r.d.branchId }));
}

/** Deletes the stored original of a source. Safe to repeat; the key is cleared only once the store confirms, so a failure is retried by the sweeper. */
async function purgeObject(db: DB, d: { id: string; storageKind: string; storageKey: string }): Promise<boolean> {
  if (!d.storageKey) return true;
  try {
    await storeFor(d.storageKind).remove(d.storageKey);
    await db.update(aiSourceDocs).set({ storageKey: "", storageKind: "" }).where(eq(aiSourceDocs.id, d.id));
    return true;
  } catch {
    return false;
  }
}

/** Retry of stored originals whose document was removed but whose object could not be deleted at the time. Returns how many were deleted. */
export async function purgeDeletedSourceObjects(db: DB, limit = 50): Promise<number> {
  const rows = await db.select({ id: aiSourceDocs.id, storageKind: aiSourceDocs.storageKind, storageKey: aiSourceDocs.storageKey }).from(aiSourceDocs).where(and(isNotNull(aiSourceDocs.deletedAt), sql`${aiSourceDocs.storageKey} <> ''`)).limit(limit);
  let n = 0;
  for (const r of rows) if (await purgeObject(db, r)) n++;
  return n;
}

export async function removeSourceDoc(db: DB, scope: Scope, id: string, ip = "") {
  if (!isUuid(id)) throw new UserError("Document not found.");
  const [d] = await db.select().from(aiSourceDocs).where(and(eq(aiSourceDocs.id, id), isNull(aiSourceDocs.deletedAt), branchCond(scope, aiSourceDocs.branchId)));
  if (!d) throw new UserError("Document not found.");
  await db.transaction(async (tx) => {
    const x = tx as unknown as DB;
    // The extracted text goes with the document; the original file follows below (and is retried by the sweeper if the store is down).
    await x.update(aiSourceDocs).set({ deletedAt: new Date(), text: "" }).where(eq(aiSourceDocs.id, id));
    await x.delete(aiBankQuestions).where(inArray(aiBankQuestions.sourceDocId, [id]));
  });
  const purged = await purgeObject(db, d);
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: d.branchId, action: "ai.source_remove", entity: "ai_source_doc", entityId: id, details: { objectDeleted: purged }, ip });
}
