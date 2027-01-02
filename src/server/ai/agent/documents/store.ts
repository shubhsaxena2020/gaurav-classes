import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, lt, sql } from "drizzle-orm";
import { agentWork, aiChatMessages, branches as centres } from "@/db/schema";
import { AuthzError, UserError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { viewerContext } from "@/server/access";
import { aiScope, assertAiSwitches } from "../call";
import type { FileCard } from "../events";
import { authRevision } from "../lifecycle";
import type { ToolCtx } from "../tools";
import type { DocumentSpec, Format, Output, Spec } from "./spec";
import type { CardSource } from "../events";
import { expiry, kind } from "./download";
import { cleanHeader as clean, letterhead } from "./letterhead";
import { printLayout } from "./stationery";

const MiB = 1024 * 1024;
let rendering = 0;
const waiting = new Set<() => void>();

async function takeSlot({ signal, emit }: ToolCtx) {
  signal?.throwIfAborted();
  if (rendering < 2) {
    rendering++;
    return;
  }
  const step = { id: randomUUID(), label: "Your file is next in line" };
  emit?.({ type: "step", step: { ...step, status: "running" } });
  try {
    await new Promise<void>((resolve, reject) => {
      function finish(error?: unknown) {
        waiting.delete(start);
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        if (error !== undefined) reject(error);
        else resolve();
      }
      const start = () => finish();
      const cancel = () => finish(signal?.reason);
      const timer = setTimeout(() => finish(new UserError("The file service is busy. Please try again in a moment.")), 25_000);
      waiting.add(start);
      signal?.addEventListener("abort", cancel);
      if (signal?.aborted) cancel();
    });
  } catch (error) {
    emit?.({ type: "step", step: { ...step, status: "failed" } });
    throw error;
  }
  return step;
}

// 28,800 short cells took 18 s in the annual PDF check. Allow room for cold start and storage.
function checkSize(doc: DocumentSpec, format: Format) {
  let cost = 0;
  for (const b of doc.blocks) {
    if (b.type === "table" || b.type === "chart") {
      for (const row of b.rows) for (const v of row) cost += Math.max(1, Math.ceil(String(v ?? "").length / 40));
    } else if (b.type === "page_break") cost += 120;
    else cost += Math.ceil(JSON.stringify(b).length / 40);
  }
  cost += (doc.print?.pages.length ?? 0) * 120;
  if (cost > ({ pdf: 48000, docx: 32000, xlsx: 100000, pptx: 12000, csv: 200000 })[format])
    throw new UserError("This would take too long. Choose one batch or one month at a time.");
}

const hindi: Record<string, string> = {
  student: "विद्यार्थी", name: "नाम", date: "दिनांक", receipt: "रसीद", batch: "बैच", branch: "शाखा",
  phone: "फ़ोन", kind: "प्रकार", mode: "भुगतान का तरीका", received: "प्राप्त राशि", refunded: "वापसी",
  net: "शुद्ध राशि", amount: "राशि", cashier: "कैशियर", fee: "शुल्क", paid: "भुगतान", balance: "शेष राशि",
  overdue: "बकाया", overdue_since: "बकाया की तिथि", status: "स्थिति", teacher: "शिक्षक", subject: "विषय",
  test: "परीक्षा", rank: "स्थान", score: "अंक", classes: "कक्षाएँ", taken: "ली गई कक्षाएँ",
};

export async function render(doc: DocumentSpec, format: Format): Promise<Output> {
  if (doc.onePage && !["pdf", "xlsx"].includes(format))
    throw new UserError("Choose PDF for a guaranteed one-page layout. Other editors can reflow the text.");
  const output = await encode(doc, format);
  if (doc.onePage && format === "pdf" && output.parts !== 1)
    throw new UserError("This needs " + output.parts + " pages at a readable size. Shorten the text or choose fewer rows for one page.");
  return output;
}

async function encode(doc: DocumentSpec, format: Format): Promise<Output> {
  switch (format) {
    case "pdf": return (await import("./pdf")).pdf(doc);
    case "docx": return doc.fill ? doc.fill() : (await import("./word")).word(doc);
    case "pptx": return doc.fill ? doc.fill() : (await import("./slides")).slides(doc);
    case "xlsx": return doc.fill ? doc.fill() : (await import("./sheets")).xlsx(doc);
    case "csv": return (await import("./sheets")).csv(doc);
  }
}

export type Recipe = { parentId?: string; spec: Spec; sources: { ref: string; source: CardSource }[]; userNumbers?: number[]; edition?: import("./bank").Edition };

export async function createFile(ctx: ToolCtx, doc: DocumentSpec, format: Format, recipe?: Recipe): Promise<FileCard> {
  checkSize(doc, format);
  const step = await takeSlot(ctx);
  try {
    if (step) ctx.emit?.({ type: "step", step: { ...step, status: "done" } });
    return await saveFile(ctx, doc, format, recipe);
  } finally {
    // Transfer the slot directly so a new request cannot jump the queue.
    const next = waiting.values().next().value;
    if (next) next();
    else rendering--;
  }
}

export async function saveInspectedFile(ctx: ToolCtx, title: string, format: Format, output: Output) {
  return saveFile(ctx, { title, date: "", blocks: [] }, format, undefined, output);
}

async function saveFile(ctx: ToolCtx, doc: DocumentSpec, format: Format, recipe?: Recipe, inspected?: Output): Promise<FileCard> {
  const { db, scope, signal } = ctx;
  if (!can(scope.role, "assistant.use")) throw new AuthzError();
  signal?.throwIfAborted();
  const branchId = await assertAiSwitches(db, scope, "assistant");
  const revision = await authRevision(db, scope.userId);
  const branches = (await aiScope(db, scope, "assistant")).branchIds;
  let student: string | undefined;
  if (scope.role === "student" || scope.role === "parent") {
    const child = await viewerContext(db, { id: scope.userId, role: scope.role }, ctx.child);
    if (!child || !branches.includes(child.branchId)) throw new AuthzError();
    student = child.studentId;
  }
  signal?.throwIfAborted();
  // Never choose one centre's phone arbitrarily for a multi-centre report.
  const names = new Set(doc.blocks.flatMap(b => {
    if (b.type !== "table") return [];
    const i = b.columns.findIndex(c => c.key === "branch");
    return i < 0 ? [] : b.rows.map(r => r[i]).filter(Boolean);
  }));
  const [branch] = branches.length === 1 || names.size === 1
    ? await db.select({ id: centres.id, name: centres.name, phone: centres.phone, address: centres.address }).from(centres)
      .where(and(inArray(centres.id, branches), branches.length === 1 ? undefined : eq(centres.name, String([...names][0]))))
    : [];
  const centre = [clean(branch?.name), clean(branch?.phone)].filter(Boolean).join("  ·  ");
  const opts = recipe?.spec;
  const change = "revisionLabel" in ctx && typeof ctx.revisionLabel === "string" ? ctx.revisionLabel : "";
  const brand = branch ? await letterhead(db, branch.id) : {};
  doc = { ...doc, ...brand, biggerHeadings: opts?.bigger_headings,
    address: opts?.address === false ? undefined : clean(branch?.address),
    paperSize: opts?.paper_size, marginMm: opts?.extra_margin_mm, onePage: opts?.one_page };
  if (opts?.heading_language === "hi") {
    doc.blocks = doc.blocks.map(b => b.type !== "table" && b.type !== "chart" ? b :
      { ...b, columns: b.columns.map(c => ({ ...c, label: hindi[c.key] ?? hindi[c.label.toLowerCase()] ?? c.label })) });
  }
  if (doc.fill && doc.onePage) throw new UserError("An uploaded template controls its own page layout. Choose a new file for one page.");
  const print = doc.print && recipe
    ? printLayout({ ...recipe.spec, subtitle: doc.subtitle }, doc.blocks, doc.date, centre,
      (doc.logo || doc.address ? 50 : 0) + (doc.signature ? 24 : 0)) : doc.print;
  const bulk = format === "pdf" && !student && !doc.fill ? await import("./bulk") : undefined;
  const sheets = bulk?.printSheets({ ...doc, print });
  const progress = sheets && sheets.length + " pages · Open to check progress, stop or continue";
  let { bytes, parts } = inspected ?? await render(progress ? { title: doc.title, date: doc.date, centre,
    blocks: [{ type: "paragraph", text: progress }] } : { ...doc, centre, print }, format);
  if (recipe?.spec.blocks[0]?.type === "centre_report") {
    for (const limit of [5, 3, 1]) {
      if ((parts ?? 0) <= 8) break;
      const blocks = doc.blocks.map((b, index) => {
        if (!index || b.type !== "table" || b.rows.length <= limit) return b;
        const total = /first \d+ of (\d+)/.exec(b.basis)?.[1] ?? b.rows.length;
        return { ...b, rows: b.rows.slice(0, limit), basis: "Showing the first " + limit + " of " + total + " rows." };
      });
      ({ bytes, parts } = await render({ ...doc, blocks, centre, print }, format));
    }
  }
  if (bytes.length > 3 * MiB) throw new UserError("This file exceeds 3 MB. Choose fewer records.");
  signal?.throwIfAborted();
  const id = randomUUID(), href = "/api/assistant/files/" + id;
  const title = [change, doc.title].filter(Boolean).join(" - ").replace(/[^\p{L}\p{M}\p{N} _()-]+/gu, " ").replace(/\s+/g, " ").trim();
  const name = (Array.from(title).slice(0, 80).join("").trim() || "Report") + "." + format;
  const data = { name, format, size: bytes.length, base64: bytes.toString("base64"), revision, branches, student };
  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gc-assistant-exports'))`);
    const exports = and(eq(agentWork.kind, kind), sql`ref like 'export:%'`);
    await tx.delete(agentWork).where(and(eq(agentWork.kind, "assistant_student_reports"), lt(agentWork.createdAt, expiry())));
    // Bytes expire after 30 days. Keep the read plan while its download button is still in chat.
    await tx.delete(agentWork).where(and(eq(agentWork.kind, kind), lt(agentWork.createdAt, expiry()),
      sql`(ref like 'export:%' or (ref like 'remake:%' and not exists (
        select 1 from ${aiChatMessages} m where m.user_id = ${agentWork.userId}
          and m.role = 'assistant' and strpos(m.cards::text, '/api/assistant/files/' || substr(${agentWork.ref}, 8)) > 0
      )))`));
    // Only read sizes. Evict my oldest first for my quota, then oldest remaining for the centre.
    const files = await tx.select({ id: agentWork.id, owner: agentWork.userId, size: sql<number>`(data->>'size')::int` })
      .from(agentWork).where(exports).orderBy(asc(agentWork.createdAt), asc(agentWork.id));
    const evict = new Set<string>();
    for (const [limit, entries] of [[25, files.filter(f => f.owner === scope.userId)], [50, files]] as const) {
      let used = entries.reduce((sum, f) => sum + (evict.has(f.id) ? 0 : f.size), bytes.length);
      for (const f of entries) {
        if (used <= limit * MiB) break;
        if (!evict.has(f.id)) { evict.add(f.id); used -= f.size; }
      }
    }
    if (evict.size) await tx.delete(agentWork).where(inArray(agentWork.id, [...evict]));
    if (recipe) await tx.insert(agentWork).values({ branchId, userId: scope.userId, kind, ref: "remake:" + id,
      data: { recipe, revision, student, name } });
    await tx.insert(agentWork).values({ id, branchId, userId: scope.userId, kind, ref: "export:" + id, data });
    if (sheets && bulk) {
      const job = { branchId, userId: scope.userId, kind: bulk.kind };
      await tx.insert(agentWork).values({ ...job, ref: id, data: { branches, revision, paused: false, updated: Date.now(),
        next: 0, version: 0, batches: [], print: { title: doc.title, count: sheets.length },
        template: { ...doc, centre, blocks: [], print: undefined } } });
      await tx.insert(agentWork).values(sheets.map((sheet, i) => ({ ...job, ref: id + ":" + i, data: sheet })));
    }
  });
  if (sheets && bulk) await bulk.scheduleReports(db, id, scope.userId);
  // How many exam questions the file holds, so an order with a count is checked against what was written.
  const questions = Math.max(0, ...doc.blocks.map(b => b.type === "paper" ? b.questions.length : b.type === "list" ? b.items.length : 0));
  return { type: "file", format, name, ...(questions ? { questions } : {}), title: progress ? doc.title + " · " + progress : doc.title, href, bytes: bytes.length, parts: sheets?.length ?? parts,
    ...(format === "pdf" ? { previewHref: href + "?view=1" } : {}) };
}
