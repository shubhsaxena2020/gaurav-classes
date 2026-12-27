import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, chapters, contentAccessLog, contentItems, contentProgress, students } from "@/db/schema";
import { NOTE_MIME, sniffNoteFile } from "@/lib/file-sniff";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { isUuid, studentContext, workableBatch, workableBatches, type BatchLite } from "./access";
import type { Scope } from "./scope";
import { newFileKey, storeFor, uploadStore, type Disposition } from "./storage";

export type ContentType = "video" | "notes" | "dpp" | "link";
export type Visibility = "draft" | "scheduled" | "live";
export const MAX_PDF_BYTES = 3 * 1024 * 1024;

type ItemRowDb = typeof contentItems.$inferSelect;
export const visibilityOf = (i: Pick<ItemRowDb, "status" | "publishAt">, now = new Date()): Visibility =>
  i.status !== "published" ? "draft" : i.publishAt && i.publishAt.getTime() > now.getTime() ? "scheduled" : "live";

/** The one place that decides what a student may see: published and not scheduled for later. */
const liveCond = (now: Date) => and(eq(contentItems.status, "published"), or(isNull(contentItems.publishAt), lte(contentItems.publishAt, now)));

/** Accepts a bare 11-character id or any common YouTube URL form and returns the id. */
export function parseYoutubeId(input: string): string | null {
  const s = input.trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  try {
    const u = new URL(s);
    const host = u.hostname.replace(/^www\.|^m\./, "");
    let id: string | null = null;
    if (host === "youtu.be") id = u.pathname.slice(1).split("/")[0];
    else if (host === "youtube.com" || host === "youtube-nocookie.com") {
      id = u.searchParams.get("v") ?? (/^\/(embed|live|shorts|v)\/([\w-]{11})/.exec(u.pathname)?.[2] ?? null);
    }
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

export const isPdf = (b: Buffer) => b.length > 5 && b.subarray(0, 5).toString("latin1") === "%PDF-";

async function requireWorkable(db: DB, scope: Scope, batchId: string): Promise<BatchLite> {
  const b = await workableBatch(db, scope, batchId);
  if (!b) throw new AuthzError("You can only add or change content for batches you teach.");
  return b;
}

// ---------------------------------------------------------------------------------------------
// Staff side: chapters and items
// ---------------------------------------------------------------------------------------------
export type ItemRow = {
  id: string;
  chapterId: string;
  type: ContentType;
  title: string;
  lang: string;
  status: "draft" | "published";
  publishAt: Date | null;
  visibility: Visibility;
  storageKind: string;
  picture: boolean;
  allowDownload: boolean;
  views: number;
  viewers: number;
};
export type ChapterRow = { id: string; title: string; subject: string; items: ItemRow[] };

export async function getLibrary(db: DB, scope: Scope, batchId: string, now = new Date()) {
  const batch = await requireWorkable(db, scope, batchId);
  return (await staffLibraries(db, [batch], now))[0];
}

export async function staffLibraries(db: DB, list: BatchLite[], now = new Date()) {
  if (!list.length) return [];
  const ids = list.map(b => b.id);
  const chs = await db.select().from(chapters).where(and(inArray(chapters.batchId, ids), isNull(chapters.deletedAt))).orderBy(asc(chapters.ord), asc(chapters.createdAt));
  const items = await db
    .select({
      i: contentItems,
      views: sql<number>`(select count(*)::int from ${contentAccessLog} l where l.item_id = content_items.id and l.kind = 'view')`,
      viewers: sql<number>`(select count(distinct l.user_id)::int from ${contentAccessLog} l where l.item_id = content_items.id)`,
    })
    .from(contentItems)
    .where(and(inArray(contentItems.batchId, ids), isNull(contentItems.deletedAt)))
    .orderBy(asc(contentItems.ord), asc(contentItems.createdAt));
  const out: ChapterRow[] = chs.map((c) => ({
    id: c.id,
    title: c.title,
    subject: c.subject,
    items: items
      .filter((r) => r.i.chapterId === c.id)
      .map((r) => ({
        id: r.i.id,
        chapterId: r.i.chapterId,
        type: r.i.type,
        title: r.i.title,
        lang: r.i.lang,
        status: r.i.status,
        publishAt: r.i.publishAt,
        visibility: visibilityOf(r.i, now),
        storageKind: r.i.storageKind,
        picture: materialExtension(r.i.storageRef) !== "pdf",
        allowDownload: r.i.allowDownload,
        views: r.views,
        viewers: r.viewers,
      })),
  }));
  const counts = await db.select({ id: batches.id, count: sql<number>`(
    select count(*)::int from ${students} st where st.active and st.deleted_at is null and (
      exists (select from enrolments en where en.student_id=st.id and en.batch_id=batches.id and en.status='active')
      or exists (select from store_bills b where b.student_id=st.id and b.branch_id=st.branch_id and b.reversed_on is null and b.paid=b.total
        and b.lines @> jsonb_build_array(jsonb_build_object('batchId', batches.id::text, 'testsOnly', false)))
    ))` }).from(batches).where(inArray(batches.id, ids));
  return list.map(batch => ({ batch, count: counts.find(c => c.id === batch.id)?.count ?? 0, chapters: out.filter((_, i) => chs[i].batchId === batch.id) }));
}

export async function addChapter(db: DB, scope: Scope, batchId: string, titleRaw: string, ip = "", subject = "") {
  const batch = await requireWorkable(db, scope, batchId);
  const title = titleRaw.trim();
  if (title.length < 2) throw new UserError("Enter the chapter title.");
  const [{ n }] = await db.select({ n: sql<number>`coalesce(max(${chapters.ord}), 0)::int` }).from(chapters).where(eq(chapters.batchId, batchId));
  const [row] = await db.insert(chapters).values({ branchId: batch.branchId, batchId, subject: subject.trim().slice(0, 80), title: title.slice(0, 120), ord: n + 1 }).returning();
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: "chapter.create", entity: "chapter", entityId: row.id, details: { batchId }, ip });
  return row;
}

export async function removeChapter(db: DB, scope: Scope, chapterId: string, ip = "") {
  if (!isUuid(chapterId)) throw new UserError("Chapter not found.");
  const [ch] = await db.select().from(chapters).where(and(eq(chapters.id, chapterId), isNull(chapters.deletedAt)));
  if (!ch) throw new UserError("Chapter not found.");
  const batch = await requireWorkable(db, scope, ch.batchId);
  const now = new Date();
  await db.update(contentItems).set({ deletedAt: now }).where(and(eq(contentItems.chapterId, chapterId), isNull(contentItems.deletedAt)));
  await db.update(chapters).set({ deletedAt: now }).where(eq(chapters.id, chapterId));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: "chapter.remove", entity: "chapter", entityId: chapterId, ip });
}

export type ItemInput = {
  id?: string;
  chapterId: string;
  type: ContentType;
  title: string;
  lang: "en" | "hi";
  /** video: a YouTube id or URL. link: an https URL. Ignored for notes and dpp. */
  source: string;
  file?: { bytes: Buffer; name: string };
  allowDownload: boolean;
  /** draft = hidden; now = visible immediately; schedule = visible from publishAt. */
  publish: "draft" | "now" | "schedule";
  publishAt?: Date | null;
};

async function storeMaterial(batchId: string, file: ItemInput["file"]) {
  if (!file?.bytes.length) throw new UserError("Choose a PDF, JPG or PNG file.");
  if (file.bytes.length > MAX_PDF_BYTES) throw new UserError("This file is larger than 3 MB. Choose a smaller file.");
  const kind = sniffNoteFile(file.bytes);
  if (!kind) throw new UserError("Choose a real PDF, JPG or PNG file.");
  const store = uploadStore();
  const storageRef = newFileKey(batchId, kind);
  await store.put(storageRef, file.bytes, NOTE_MIME[kind]);
  return { storageKind: store.kind, storageRef, sizeBytes: file.bytes.length };
}

export async function addItem(db: DB, scope: Scope, batchId: string, input: ItemInput, ip = "") {
  const batch = await requireWorkable(db, scope, batchId);
  const title = input.title.trim();
  if (title.length < 2) throw new UserError("Enter a title.");
  if (!isUuid(input.chapterId)) throw new UserError("Pick a chapter.");
  // The chapter must belong to this very batch, so an item can never be filed under another batch's chapter.
  const [ch] = await db.select({ id: chapters.id }).from(chapters).where(and(eq(chapters.id, input.chapterId), eq(chapters.batchId, batchId), isNull(chapters.deletedAt)));
  if (!ch) throw new UserError("Pick a chapter of this batch.");
  let storageKind: string;
  let storageRef: string;
  let sizeBytes = 0;
  if (input.type === "video") {
    const id = parseYoutubeId(input.source);
    if (!id) throw new UserError("Paste a YouTube link or the 11-character video id.");
    storageKind = "youtube";
    storageRef = id;
  } else if (input.type === "link") {
    let u: URL;
    try {
      u = new URL(input.source.trim());
    } catch {
      throw new UserError("Enter a full link starting with https://");
    }
    if (u.protocol !== "https:") throw new UserError("Enter a full link starting with https://");
    storageKind = "link";
    storageRef = u.toString();
  } else {
    ({ storageKind, storageRef, sizeBytes } = await storeMaterial(batchId, input.file));
  }
  let status: "draft" | "published" = "draft";
  let publishAt: Date | null = null;
  if (input.publish === "now") status = "published";
  if (input.publish === "schedule") {
    if (!input.publishAt || Number.isNaN(input.publishAt.getTime())) throw new UserError("Pick the date and time to publish.");
    status = "published";
    publishAt = input.publishAt;
  }
  const [{ n }] = await db.select({ n: sql<number>`coalesce(max(${contentItems.ord}), 0)::int` }).from(contentItems).where(eq(contentItems.chapterId, input.chapterId));
  const [row] = await db
    .insert(contentItems)
    .values({
      branchId: batch.branchId,
      batchId,
      id: input.id,
      chapterId: input.chapterId,
      type: input.type,
      title: title.slice(0, 160),
      lang: input.lang,
      status,
      publishAt,
      storageKind,
      storageRef,
      sizeBytes,
      allowDownload: input.type === "notes" || input.type === "dpp" ? input.allowDownload : false,
      ord: n + 1,
      createdBy: scope.userId,
    })
    .returning();
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: "content.create", entity: "content_item", entityId: row.id, details: { batchId, type: input.type, status }, ip });
  return row;
}

async function staffItem(db: DB, scope: Scope, itemId: string) {
  if (!isUuid(itemId)) throw new UserError("Item not found.");
  const [it] = await db.select().from(contentItems).where(and(eq(contentItems.id, itemId), isNull(contentItems.deletedAt)));
  if (!it) throw new UserError("Item not found.");
  const batch = await requireWorkable(db, scope, it.batchId);
  return { it, batch };
}

export async function setItemPublication(db: DB, scope: Scope, itemId: string, to: { mode: "draft" | "now" | "schedule"; at?: Date | null }, ip = "") {
  const { it, batch } = await staffItem(db, scope, itemId);
  if (to.mode === "schedule" && (!to.at || Number.isNaN(to.at.getTime()))) throw new UserError("Pick the date and time to publish.");
  const set = to.mode === "draft" ? { status: "draft" as const, publishAt: null } : to.mode === "now" ? { status: "published" as const, publishAt: null } : { status: "published" as const, publishAt: to.at! };
  await db.update(contentItems).set({ ...set, updatedAt: new Date() }).where(eq(contentItems.id, it.id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: `content.${to.mode === "draft" ? "unpublish" : to.mode === "now" ? "publish" : "schedule"}`, entity: "content_item", entityId: it.id, ip });
}

export async function removeItem(db: DB, scope: Scope, itemId: string, ip = "") {
  const { it, batch } = await staffItem(db, scope, itemId);
  await db.update(contentItems).set({ deletedAt: new Date() }).where(eq(contentItems.id, it.id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: "content.remove", entity: "content_item", entityId: it.id, ip });
}

export async function editMaterial(db: DB, scope: Scope, itemId: string, change:
  | { kind: "rename"; title: string }
  | { kind: "move"; chapterId: string }
  | { kind: "replace"; file: ItemInput["file"] }
  | { kind: "restore" }, ip = "") {
  if (!isUuid(itemId)) throw new UserError("Choose study material first.");
  const [item] = await db.select().from(contentItems).where(eq(contentItems.id, itemId)).for("update");
  if (!item || (!!item.deletedAt !== (change.kind === "restore"))) throw new UserError("This material has changed. Refresh the list.");
  const batch = await requireWorkable(db, scope, item.batchId);
  const patch: Partial<ItemRowDb> = { updatedAt: new Date() };
  switch (change.kind) {
    case "rename":
      if (change.title.trim().length < 2) throw new UserError("Enter at least two characters.");
      patch.title = change.title.trim().slice(0, 160);
      break;
    case "move":
    case "restore": {
      const id = change.kind === "move" ? change.chapterId : item.chapterId;
      if (!isUuid(id)) throw new UserError("Choose a chapter.");
      const [ch] = await db.select().from(chapters).where(and(eq(chapters.id, id), isNull(chapters.deletedAt)));
      if (!ch) throw new UserError("Choose an existing chapter.");
      const target = await requireWorkable(db, scope, ch.batchId);
      if (target.branchId !== batch.branchId) throw new AuthzError("Choose a class at the same centre.");
      Object.assign(patch, { batchId: ch.batchId, chapterId: id, deletedAt: null });
      break;
    }
    case "replace":
      if (item.type !== "notes" && item.type !== "dpp") throw new UserError("Only a file can be replaced.");
      Object.assign(patch, await storeMaterial(batch.id, change.file));
      await db.delete(contentProgress).where(eq(contentProgress.itemId, itemId));
      break;
  }
  await db.update(contentItems).set(patch).where(eq(contentItems.id, item.id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: "content." + change.kind, entity: "content_item", entityId: item.id, ip });
}

/** Batches shown on the content landing page, with item counts. */
export async function contentOverview(db: DB, scope: Scope, now = new Date()) {
  const list = await workableBatches(db, scope);
  if (!list.length) return [];
  const counts = await db
    .select({ batchId: contentItems.batchId, status: contentItems.status, publishAt: contentItems.publishAt })
    .from(contentItems)
    .where(and(inArray(contentItems.batchId, list.map((b) => b.id)), isNull(contentItems.deletedAt)));
  return list.map((b) => {
    const mine = counts.filter((c) => c.batchId === b.id).map((c) => visibilityOf(c, now));
    return { batch: b, live: mine.filter((v) => v === "live").length, draft: mine.filter((v) => v === "draft").length, scheduled: mine.filter((v) => v === "scheduled").length };
  });
}

// ---------------------------------------------------------------------------------------------
// Student side: only through an active enrolment, only published items
// ---------------------------------------------------------------------------------------------
export async function studentBatches(db: DB, userId: string) {
  const ctx = await studentContext(db, userId);
  if (!ctx || !ctx.batchIds.length) return [];
  return db.select({ id: batches.id, name: batches.name }).from(batches).where(inArray(batches.id, ctx.batchIds)).orderBy(asc(batches.name));
}

export function materialExtension(key: string) {
  return /\.(jpg|png)$/i.exec(key)?.[1].toLowerCase() ?? "pdf";
}

export type StudentItem = { lastOpened: Date | null; picture: boolean; id: string; type: ContentType; title: string; lang: string; seconds: number; completed: boolean; allowDownload: boolean };

/** Null when the student is not enrolled in the batch. Unpublished and scheduled items are not even counted. */
export async function studentLibrary(db: DB, userId: string, batchId: string, now = new Date()) {
  const ctx = await studentContext(db, userId);
  if (!ctx || !isUuid(batchId) || !ctx.batchIds.includes(batchId)) return null;
  return (await studentLibraries(db, userId, ctx, [batchId], now))[0] ?? null;
}

export async function studentLibraries(db: DB, userId: string, ctx: NonNullable<Awaited<ReturnType<typeof studentContext>>>, ids = ctx.batchIds, now = new Date()) {
  if (!ids.length) return [];
  const list = await db.select({ id: batches.id, name: batches.name }).from(batches).where(inArray(batches.id, ids)).orderBy(asc(batches.name));
  const chs = await db.select().from(chapters).where(and(inArray(chapters.batchId, ids), isNull(chapters.deletedAt))).orderBy(asc(chapters.ord));
  const items = await db
    .select({ i: contentItems, seconds: contentProgress.seconds, completed: contentProgress.completed,
      lastOpened: sql<Date | null>`(select max(l.at) from ${contentAccessLog} l where l.item_id = content_items.id and l.user_id = ${userId})`.mapWith(contentAccessLog.at) })
    .from(contentItems)
    .leftJoin(contentProgress, and(eq(contentProgress.itemId, contentItems.id), eq(contentProgress.studentId, ctx.studentId)))
    .where(and(inArray(contentItems.batchId, ids), isNull(contentItems.deletedAt), liveCond(now)))
    .orderBy(asc(contentItems.ord), asc(contentItems.createdAt));
  const chapterRows = chs
    .map((c) => ({
      id: c.id,
      batchId: c.batchId,
      title: c.title,
      subject: c.subject,
      items: items
        .filter((r) => r.i.chapterId === c.id)
        .map((r): StudentItem => ({ lastOpened: r.lastOpened, picture: materialExtension(r.i.storageRef) !== "pdf", id: r.i.id, type: r.i.type, title: r.i.title, lang: r.i.lang, seconds: r.seconds ?? 0, completed: r.completed ?? false, allowDownload: r.i.allowDownload })),
    }))
    .filter((c) => c.items.length);
  return list.map(batch => ({ batch, chapters: chapterRows.filter(c => c.batchId === batch.id) }));
}

// ---------------------------------------------------------------------------------------------
// Reading one item (page, player and file download all go through this)
// ---------------------------------------------------------------------------------------------
export type Viewer = { id: string; name: string; role: Scope["role"]; branchIds: string[] };
export type ReadableItem = { item: ItemRowDb; batchName: string; mode: "staff" | "student"; studentId: string | null; studentName: string; studentPhone: string };

/**
 * Item the viewer may open, or null. Staff: their batches (drafts included, for preview). Students: published and
 * already live, in a batch they are enrolled in. Everyone else, including a student of another batch: null.
 */
export async function readableItem(db: DB, viewer: Viewer, scope: Scope, itemId: string, now = new Date()): Promise<ReadableItem | null> {
  if (!isUuid(itemId)) return null;
  const [it] = await db.select().from(contentItems).where(and(eq(contentItems.id, itemId), isNull(contentItems.deletedAt)));
  if (!it) return null;
  const [b] = await db.select({ name: batches.name }).from(batches).where(eq(batches.id, it.batchId));
  if (viewer.role === "student") {
    const ctx = await studentContext(db, viewer.id);
    if (!ctx || !ctx.batchIds.includes(it.batchId) || visibilityOf(it, now) !== "live") return null;
    return { item: it, batchName: b?.name ?? "", mode: "student", studentId: ctx.studentId, studentName: ctx.name, studentPhone: ctx.phone };
  }
  if (viewer.role === "super_admin" || viewer.role === "branch_admin" || viewer.role === "teacher") {
    if (!(await workableBatch(db, scope, it.batchId))) return null;
    return { item: it, batchName: b?.name ?? "", mode: "staff", studentId: null, studentName: viewer.name, studentPhone: "" };
  }
  return null;
}

const ipHash = (ip: string) => createHash("sha256").update(`gc-ip:${ip}`).digest("hex").slice(0, 16);

export async function logAccess(db: DB, viewerId: string, item: ItemRowDb, kind: "view" | "download", ip = "") {
  await db.insert(contentAccessLog).values({ branchId: item.branchId, batchId: item.batchId, itemId: item.id, userId: viewerId, kind, ipHash: ipHash(ip) });
}

/**
 * Time-limited link to a notes/DPP file. Authorisation happens here (enrolment, published, download flag); the link
 * itself then only carries a 10 minute signature. Null when the viewer may not open the item.
 */
export async function fileLinkFor(db: DB, viewer: Viewer, scope: Scope, itemId: string, disposition: Disposition, ip = "", now = Date.now()) {
  const r = await readableItem(db, viewer, scope, itemId, new Date(now));
  if (!r || (r.item.type !== "notes" && r.item.type !== "dpp")) return null;
  if (disposition === "attachment" && r.mode === "student" && !r.item.allowDownload) return null;
  if (r.mode === "student") await logAccess(db, viewer.id, r.item, disposition === "attachment" ? "download" : "view", ip);
  const url = await storeFor(r.item.storageKind).signedGetUrl(r.item.storageRef, { userId: viewer.id, disposition, filename: `${r.item.title}.${materialExtension(r.item.storageRef)}`, now });
  return { url };
}

export async function saveProgress(db: DB, userId: string, itemId: string, seconds: number, completed: boolean, now = new Date()) {
  const ctx = await studentContext(db, userId);
  if (!ctx || !isUuid(itemId)) throw new AuthzError();
  const [it] = await db.select().from(contentItems).where(and(eq(contentItems.id, itemId), isNull(contentItems.deletedAt)));
  if (!it || !ctx.batchIds.includes(it.batchId) || visibilityOf(it, now) !== "live") throw new AuthzError();
  const secs = Math.max(0, Math.min(Math.floor(seconds) || 0, 24 * 3600));
  await db
    .insert(contentProgress)
    .values({ studentId: ctx.studentId, itemId, branchId: it.branchId, seconds: secs, completed })
    .onConflictDoUpdate({
      target: [contentProgress.studentId, contentProgress.itemId],
      set: { seconds: secs, completed: sql`${contentProgress.completed} or ${completed}`, updatedAt: now },
    });
}

export async function myProgress(db: DB, userId: string, itemId: string) {
  const ctx = await studentContext(db, userId);
  if (!ctx || !isUuid(itemId)) return { seconds: 0, completed: false };
  const [p] = await db.select().from(contentProgress).where(and(eq(contentProgress.studentId, ctx.studentId), eq(contentProgress.itemId, itemId)));
  return { seconds: p?.seconds ?? 0, completed: p?.completed ?? false };
}
