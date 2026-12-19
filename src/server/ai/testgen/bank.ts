import { createHash } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { aiBankQuestions, aiSourceDocs } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { sniffNoteFile } from "@/lib/file-sniff";
import { isUuid } from "../../access";
import { assertLiveBranch } from "../../live-branch";
import { branchCond, type Scope } from "../../scope";
import { newFileKey, uploadStore } from "../../storage";
import { extractPdfText, joinPages } from "./extract";
import { fingerprintOf, parsePaperText } from "./paper-parse";

export const MAX_SOURCE_BYTES = 3 * 1024 * 1024;
export const MAX_SOURCE_PAGES = 120;
export const MAX_SOURCE_CHARS = 250_000;
export const NO_TEXT_MESSAGE = "This PDF has no text layer (it looks like scanned images), so nothing could be read from it. Upload a text PDF, or paste the questions as text. OCR is not run, and no questions were made up.";
const STAFF = ["super_admin", "branch_admin", "teacher"];

export type SourceInput = { branchId: string; title: string; kind?: "past_paper" | "notes" | "web"; exam?: string; year?: number | null; subjectName?: string; file?: { bytes: Buffer; name: string }; text?: string; sourceUrl?: string };
export type SourceResult = { id: string; status: "ready" | "no_text" | "failed"; pageCount: number; textPages: number; questionsFound: number; added: number; duplicates: number; message: string };

const fp = (body: string, options: string[]) => createHash("sha1").update(fingerprintOf(body, options)).digest("hex");

/** Adds a past paper / notes file (PDF with a text layer) or pasted text to the generator's library and indexes its questions. */
export async function addSourceDocument(db: DB, scope: Scope, input: SourceInput, ip = ""): Promise<SourceResult> {
  if (!STAFF.includes(scope.role)) throw new AuthzError();
  await assertLiveBranch(db, scope, input.branchId);
  const title = input.title.trim().slice(0, 160);
  if (title.length < 2) throw new UserError("Give the document a title.");
  const year = input.year && Number.isInteger(input.year) && input.year >= 1990 && input.year <= 2100 ? input.year : null;
  let pages: string[] = [];
  let pageCount = 0;
  let textPages = 0;
  let filename = "";
  let storageKind = "";
  let storageKey = "";
  let size = 0;
  if (input.file) {
    const { bytes, name } = input.file;
    if (!bytes.length) throw new UserError("Choose a file.");
    if (bytes.length > MAX_SOURCE_BYTES) throw new UserError(`The file is larger than ${MAX_SOURCE_BYTES / 1024 / 1024} MB.`);
    const kind = sniffNoteFile(bytes);
    if (kind !== "pdf") throw new UserError(kind ? "Images are not read (there is no OCR). Upload a PDF that has a text layer, or paste the text." : "Only PDF files are accepted.");
    filename = name.trim().slice(0, 120);
    size = bytes.length;
    try {
      const t = await extractPdfText(new Uint8Array(bytes));
      pages = t.pages.slice(0, MAX_SOURCE_PAGES);
      pageCount = t.pageCount;
      textPages = t.textPages;
    } catch {
      throw new UserError("This PDF could not be opened. It may be damaged or password-protected.");
    }
    try {
      const store = uploadStore();
      storageKey = newFileKey(input.branchId, "pdf").replace(/^batch\//, "paper-sources/");
      await store.put(storageKey, bytes, "application/pdf");
      storageKind = store.kind;
    } catch {
      storageKey = ""; // the text is what the generator uses; a missing file store never blocks it
    }
  } else {
    const t = (input.text ?? "").trim();
    if (t.length < 40) throw new UserError("Paste the paper text (at least a few questions).");
    pages = [t];
    pageCount = 1;
    textPages = 1;
  }
  const text = joinPages(pages).slice(0, MAX_SOURCE_CHARS);
  const status: SourceResult["status"] = textPages === 0 ? "no_text" : "ready";
  const [doc] = await db
    .insert(aiSourceDocs)
    .values({ branchId: input.branchId, title, kind: input.kind ?? "past_paper", exam: (input.exam ?? "").trim().slice(0, 80), year, subjectName: (input.subjectName ?? "").trim().slice(0, 80), filename, sourceUrl: (input.sourceUrl ?? "").slice(0, 500), storageKind, storageKey, sizeBytes: size, pageCount, textPages, status, text: status === "ready" ? text : "", createdBy: scope.userId })
    .returning();
  let found = 0;
  let added = 0;
  if (status === "ready") {
    const parsed = parsePaperText(text);
    found = parsed.length;
    if (parsed.length) {
      const rows = parsed.map((q) => ({ branchId: input.branchId, sourceDocId: doc.id, exam: doc.exam, year: doc.year, subjectName: doc.subjectName, topic: q.section.slice(0, 120), difficulty: "medium", body: q.body.slice(0, 1500), options: q.options.slice(0, 6).map((o) => o.slice(0, 300)), answerIndex: q.answerIndex, page: q.page, fingerprint: fp(q.body, q.options) }));
      const ins = await db.insert(aiBankQuestions).values(rows).onConflictDoNothing().returning({ id: aiBankQuestions.id });
      added = ins.length;
    }
  }
  const message =
    status === "no_text"
      ? NO_TEXT_MESSAGE
      : `Read ${textPages} of ${pageCount} page(s). ${found} question(s) recognised, ${added} new${found - added ? `, ${found - added} already in the bank` : ""}.${textPages < pageCount ? ` ${pageCount - textPages} page(s) had no text layer and were skipped.` : ""}${found === 0 ? " No numbered multiple-choice questions were recognised; the text is still used as study material." : ""}`;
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

export async function removeSourceDoc(db: DB, scope: Scope, id: string, ip = "") {
  if (!isUuid(id)) throw new UserError("Document not found.");
  const [d] = await db.select().from(aiSourceDocs).where(and(eq(aiSourceDocs.id, id), isNull(aiSourceDocs.deletedAt), branchCond(scope, aiSourceDocs.branchId)));
  if (!d) throw new UserError("Document not found.");
  await db.update(aiSourceDocs).set({ deletedAt: new Date() }).where(eq(aiSourceDocs.id, id));
  await db.delete(aiBankQuestions).where(inArray(aiBankQuestions.sourceDocId, [id]));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: d.branchId, action: "ai.source_remove", entity: "ai_source_doc", entityId: id, ip });
}
