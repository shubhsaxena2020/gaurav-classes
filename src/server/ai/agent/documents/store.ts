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

export async function render(doc: DocumentSpec, format: Format): Promise<Output> {
  switch (format) {
    case "pdf": return (await import("./pdf")).pdf(doc);
    case "docx": return (await import("./word")).word(doc);
    case "pptx": return (await import("./slides")).slides(doc);
    case "xlsx": return doc.fill ? doc.fill() : (await import("./sheets")).xlsx(doc);
    case "csv": return (await import("./sheets")).csv(doc);
  }
}

export type Recipe = { spec: Spec; sources: { ref: string; source: CardSource }[]; userNumbers?: number[]; edition?: import("./bank").Edition };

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

async function saveFile(ctx: ToolCtx, doc: DocumentSpec, format: Format, recipe?: Recipe): Promise<FileCard> {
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
    ? await db.select({ name: centres.name, phone: centres.phone }).from(centres)
      .where(and(inArray(centres.id, branches), branches.length === 1 ? undefined : eq(centres.name, String([...names][0]))))
    : [];
  const centre = [branch?.name.trim(), branch?.phone.trim()].filter(Boolean).join("  ·  ");
  const print = doc.print && recipe
    ? printLayout({ ...recipe.spec, subtitle: doc.subtitle }, doc.blocks, doc.date, centre) : doc.print;
  const { bytes, parts } = await render({ ...doc, centre, print }, format);
  if (bytes.length > 3 * MiB) throw new UserError("This file exceeds 3 MB. Choose fewer records.");
  signal?.throwIfAborted();
  const id = randomUUID(), href = "/api/assistant/files/" + id;
  const title = doc.title.replace(/[^\p{L}\p{M}\p{N} _()-]+/gu, " ").replace(/\s+/g, " ").trim();
  const name = (Array.from(title).slice(0, 80).join("").trim() || "Report") + "." + format;
  const data = { name, format, size: bytes.length, base64: bytes.toString("base64"), revision, branches, student };
  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gc-assistant-exports'))`);
    const exports = and(eq(agentWork.kind, kind), sql`ref like 'export:%'`);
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
      data: { recipe, revision, student } });
    await tx.insert(agentWork).values({ id, branchId, userId: scope.userId, kind, ref: "export:" + id, data });
  });
  return { type: "file", format, name, title: doc.title, href, bytes: bytes.length, parts,
    ...(format === "pdf" ? { previewHref: href + "?view=1" } : {}) };
}
