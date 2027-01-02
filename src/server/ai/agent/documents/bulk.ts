import { createFile } from "./store";
import { and, asc, eq, gt, gte, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import { zipSync } from "fflate";
import { z } from "zod";
import type { DB } from "@/db";
import { agentWork as work, attendanceMonthly as attendance, batches, branches as centres, enrolments, students } from "@/db/schema";
import { AuthzError, UserError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { formatDate, todayIST } from "@/lib/money";
import { workableBatches } from "@/server/access";
import { balances } from "../datasets/records";
import { examRows } from "../datasets/scores";
import { submissions } from "../datasets/learning";
import { studentPage } from "./student-page";
import { cleanHeader, letterhead } from "./letterhead";
import type { DocumentSpec } from "./spec";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { aiScope, assertAiSwitches } from "../call";
import { authRevision } from "../lifecycle";
import type { ToolCtx } from "../tools";
import { expiry } from "./download";

export const kind = "assistant_student_reports";
type Run = {
  template?: DocumentSpec; print?: { title: string; count: number }; failed?: string;
  month: string; branches: string[]; revision: string; paused: boolean; version: number; next: number; updated: number;
  batches: { id: string; name: string; count: number }[];
};
const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const page = (title: string, body: string, refresh = false) => `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">${refresh ? '<meta http-equiv="refresh" content="5">' : ""}
<title>${escape(title)}</title><style>:root{color-scheme:light dark;--ink:#1f2024;--brand:#c62828;--line:#e3e3e6;--paper:white;--base:#f4f4f5}
@media(prefers-color-scheme:dark){:root{--ink:#fafafa;--brand:#ef6b6b;--line:#35353b;--paper:#17171a;--base:#0d0d0f}}
html{background:var(--base)}body{background:var(--paper);border:1px solid var(--line);border-radius:16px;font:16px/1.5 system-ui;color:var(--ink);max-width:42rem;margin:4% auto;padding:1.5rem}
h1{font-size:1.6rem;margin:.2rem 0}h2{font-size:1.1rem}small,a{color:var(--brand);font-weight:600}
button{background:#c62828;color:white;font:inherit;padding:.6rem 1.3rem;border:0;border-radius:9px;cursor:pointer}
ol{padding:0}li{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:.9rem 0;border-top:1px solid var(--line)}
progress{width:100%;accent-color:var(--brand);margin-bottom:1rem}</style>
<body><small>Gaurav Classes</small><h1>${escape(title)}</h1>${body}</body></html>`;

function roster(db: DB, branches: string[]) {
  return db.select({ id: batches.id, name: batches.name, student: sql<string>`${students.name}`.as("student_name"), studentId: enrolments.studentId, plan: enrolments.feePlanId, enrolment: sql<string>`${enrolments.id}`.as("enrolment") })
    .from(enrolments).innerJoin(batches, eq(enrolments.batchId, batches.id)).innerJoin(students, eq(students.id, enrolments.studentId))
    .where(and(inArray(batches.branchId, branches), inArray(students.branchId, branches), eq(enrolments.status, "active"),
      eq(batches.active, true), eq(students.active, true), isNull(batches.deletedAt), isNull(students.deletedAt)))
    .as("roster");
}

export async function startReports(ctx: ToolCtx, date?: string) {
  const { db, scope } = ctx;
  if (scope.role !== "super_admin" || !can(scope.role, "reports.view")) throw new AuthzError();
  const month = (date ?? todayIST(ctx.now)).slice(0, 7);
  if (month > todayIST(ctx.now).slice(0, 7)) throw new UserError("Choose this month or an earlier month.");
  const branchId = await assertAiSwitches(db, scope, "assistant");
  const current = await aiScope(db, scope, "assistant");
  const { branchIds: branches } = current;
  const allowed = await workableBatches(db, current);
  const r = roster(db, branches);
  const groups = await db.select({ id: r.id, name: r.name, count: sql<number>`count(*)::int` })
    .from(r).where(inArray(r.id, allowed.map(b => b.id))).groupBy(r.id, r.name).orderBy(asc(r.name), asc(r.id));
  if (!groups.length) throw new UserError("No active students found.");
  const total = groups.reduce((n, b) => n + b.count, 0);
  const card = await createFile(ctx, {
    title: "Student report register · " + month, date: formatDate(todayIST(ctx.now)),
    blocks: [{ type: "paragraph", text: total + " reports requested. Choose Open in chat to check progress, stop or continue, and download each batch." },
      { type: "table", title: "Students at the time of request", basis: "Active enrolments",
        columns: [{ key: "batch", label: "Batch", type: "text" }, { key: "students", label: "Students", type: "number" }],
        rows: groups.map(b => [b.name, b.count]) }],
  }, "pdf");
  const id = card.href.split("/").pop()!;
  const data: Run = { month, branches, revision: await authRevision(db, scope.userId), paused: false, updated: Date.now(), version: 0, next: 0, batches: groups };
  await db.transaction(async tx => {
    await tx.delete(work).where(and(eq(work.kind, kind), lt(work.createdAt, expiry())));
    await tx.insert(work).values({ kind, branchId, ref: id, userId: scope.userId, data });
  });
  return { ...card, title: total + " student reports · Open for progress, PDFs and ZIPs" };
}

async function lookup(db: DB, scope: Scope, id: string) {
  if (!can(scope.role, "assistant.use") || !z.uuid().safeParse(id).success) return;
  const [row] = await db.select().from(work).where(and(eq(work.kind, kind), eq(work.ref, id),
    eq(work.userId, scope.userId), gt(work.createdAt, expiry())));
  if (!row) return;
  const run = row.data as Run;
  if (run.print ? !["super_admin", "branch_admin", "teacher"].includes(scope.role)
    : scope.role !== "super_admin" || !can(scope.role, "reports.view")) return;
  if (run.revision !== await authRevision(db, scope.userId)) return;
  const current = await aiScope(db, scope, "assistant");
  if (!run.branches.every(b => current.branchIds.includes(b))) return;
  return { run, branchId: row.branchId };
}

async function studentDocument(ctx: ToolCtx, batch: { name: string; id: string }, month: string, studentId?: string) {
  const { db, now, scope } = ctx;
  const r = roster(db, scope.branchIds);
  const rows = await db.select({ name: r.student, id: r.studentId, enrolment: r.enrolment, plan: r.plan }).from(r)
    .where(and(eq(r.id, batch.id), studentId ? eq(r.studentId, studentId) : undefined)).orderBy(asc(r.student), asc(r.studentId));
  if (!rows.length) throw new UserError("This batch no longer has matching active students.");
  const first = new Date(month + "-01");
  first.setUTCMonth(first.getUTCMonth() - 2);
  const history = Map.groupBy(await db.select().from(attendance).where(and(eq(attendance.batchId, batch.id),
    inArray(attendance.studentId, rows.map(r => r.id)), gte(attendance.month, first.toISOString().slice(0, 7)),
    lte(attendance.month, month))).orderBy(asc(attendance.month)), a => a.studentId);
  const range = { batchIds: [batch.id], studentIds: studentId ? [studentId] : undefined, from: month + "-01", to: todayIST(now) };
  const { marks, parts } = await examRows(ctx, range, undefined, true, true);
  const tests = Map.groupBy(marks.sort((a, b) => String(a.date).localeCompare(String(b.date))), t => t.student_id);
  const topics = Map.groupBy(parts, t => t.student_id);
  const homework = Map.groupBy(can(scope.role, "homework.manage") ? (await submissions(ctx, undefined, range))
    .filter(r => r.date.startsWith(month)) : [], h => h.student_id);
  const fees = new Map(can(scope.role, "fees.view") ? (await balances(ctx, studentId)).map(r => [r.fee.enrolment_id, r]) : []);
  const doc: DocumentSpec = { title: "Student reports · " + month, studentPages: true,
    date: formatDate(todayIST(now)), blocks: [] };
  for (const row of rows) {
    if (doc.blocks.length) doc.blocks.push({ type: "page_break" });
    // Unpriced enrolments have zero-valued database defaults, not a recorded fee agreement.
    const account = fees.get(row.enrolment);
    const fee = account?.fee;
    const priced = row.plan || fee?.base_fee || fee?.total || fee?.paid || account?.instalments.length;
    doc.blocks.push(...studentPage({ name: row.name, batch: batch.name, month, attendance: history.get(row.id) ?? [],
      tests: tests.get(row.id) ?? [], topics: topics.get(row.id) ?? [], homework: homework.get(row.id) ?? [],
      fees: priced ? fee : undefined }));
  }
  return { doc, names: rows.map(r => r.name) };
}

export async function singleStudent(ctx: ToolCtx, id: string) {
  const scope = await aiScope(ctx.db, ctx.scope, "assistant");
  const allowed = await workableBatches(ctx.db, scope);
  const r = roster(ctx.db, scope.branchIds);
  const rows = await ctx.db.select({ id: r.id, name: r.name }).from(r)
    .where(and(eq(r.studentId, id), inArray(r.id, allowed.map(b => b.id))));
  if (rows.length !== 1) throw new UserError("Choose a student with one active batch for this monthly page.");
  return (await studentDocument({ ...ctx, scope }, rows[0], todayIST(ctx.now).slice(0, 7), id)).doc;
}

type Pack = { pdf: string; names: string[] };

async function separate(bytes: Buffer, names: string[]) {
  const { PDFDocument } = await import("pdf-lib");
  const source = await PDFDocument.load(bytes);
  const files: Record<string, Uint8Array> = {};
  for (const [i, name] of names.entries()) {
    const copy = await PDFDocument.create();
    const [page] = await copy.copyPages(source, [i]);
    copy.addPage(page);
    const title = String(i + 1).padStart(4, "0") + " " + name.replace(/[^\p{L}\p{M}\p{N} -]/gu, "").slice(0, 54);
    files[title + ".pdf"] = await copy.save();
    if (i % 10 === 9) await new Promise(resolve => setTimeout(resolve, 0));
  }
  return zipSync(files, { level: 0 });
}

// Only explicit sheets are checkpointed. Normal flowing documents keep their automatic pagination.
export function printSheets(doc: DocumentSpec) {
  const ids = doc.print?.ids;
  if (ids && ids.length >= 160) return Array.from({ length: Math.ceil(ids.length / 8) }, (_, i) =>
    ({ blocks: [], print: { ...doc.print!, ids: ids.slice(i * 8, i * 8 + 8) } }));
  if (doc.print || doc.onePage || doc.blocks.filter(b => b.type === "page_break").length < 19 ||
    !doc.blocks.every(b => ["heading", "paragraph", "list", "page_break"].includes(b.type))) return;
  const sheets: Pick<DocumentSpec, "blocks" | "print">[] = [{ blocks: [] }];
  for (const b of doc.blocks) {
    if (b.type === "page_break") sheets.push({ blocks: [] });
    else sheets.at(-1)!.blocks.push(b);
  }
  if (sheets.some(sheet => !sheet.blocks.length)) throw new UserError("Add text between each page break.");
  return sheets;
}

async function renderPage(db: DB, id: string, userId: string, run: Run, count: number) {
  const ref = id + ":" + run.next;
  const own = and(eq(work.kind, kind), eq(work.userId, userId));
  const [sheet] = await db.select().from(work).where(and(own, eq(work.ref, ref)));
  if (!sheet || !run.print || !run.template || "pdf" in (sheet.data as object)) return;
  const { pdf } = await import("./pdf");
  const result = await pdf({ ...run.template, ...sheet.data as DocumentSpec, pageNumber: run.next + 1, pageCount: count });
  if (result.parts !== 1) throw new UserError("This sheet needs more space. Shorten the text or insert a page break.");
  const next = run.next + 1;
  const last = next === count;
  let bytes = result.bytes;
  const refs = Array.from({ length: count }, (_, i) => id + ":" + i);
  if (last) {
    const { PDFDocument } = await import("pdf-lib");
    const final = await PDFDocument.create();
    const rows = await db.select().from(work).where(and(own, inArray(work.ref, refs)));
    const pages = new Map(rows.map(r => [r.ref, (r.data as Pack).pdf]));
    for (const key of refs) {
      const source = await PDFDocument.load(key === ref ? bytes : Buffer.from(pages.get(key)!, "base64"));
      const [page] = await final.copyPages(source, [0]);
      final.addPage(page);
    }
    bytes = Buffer.from(await final.save());
    if (bytes.length > 3 * 1024 * 1024) throw new UserError("The file is larger than 3 MB. Split it into smaller files.");
  }
  return db.transaction(async tx => {
    const updated = await tx.update(work).set({ data: { ...run, template: last ? undefined : run.template,
      next, version: run.version + 1, updated: Date.now() } }).where(version(id, run)).returning({ id: work.id });
    if (!updated.length) return false;
    if (last) {
      await tx.update(work).set({ data: sql`data || jsonb_build_object('base64', ${bytes.toString("base64")}::text, 'size', ${bytes.length}::int)` })
        .where(and(eq(work.id, id), eq(work.userId, userId), eq(work.kind, "assistant_file")));
      await tx.delete(work).where(and(own, inArray(work.ref, refs)));
    } else await tx.update(work).set({ data: { pdf: bytes.toString("base64") } }).where(eq(work.id, sheet.id));
    return !last;
  });
}

// Commit one complete batch at a time. A stop or competing worker invalidates the in-flight version.
const version = (id: string, run: Run) => and(eq(work.ref, id), eq(work.kind, kind), sql`(data->>'version')::int = ${run.version}`);
async function runBatch(db: DB, id: string, userId: string) {
  const user = await loadAuthedUser(db, userId);
  const state = user && await lookup(db, makeScope(user), id);
  if (!state) return;
  const { run, branchId } = state;
  if (run.paused || run.next >= (run.print?.count ?? run.batches.length)) return;
  try {
    if (run.print) return await renderPage(db, id, userId, run, run.print.count);
    return await renderBatch(db, id, userId, branchId, run, makeScope(user));
  } catch (e) {
    const reason = e instanceof UserError ? e.message : "Printing stopped. Continue to retry the unfinished part.";
    await db.update(work).set({ data: { ...run, paused: true, failed: reason, version: run.version + 1 } }).where(version(id, run));
    return false;
  }
}

async function renderBatch(db: DB, id: string, userId: string, branchId: string, run: Run, current: Scope) {
  const batch = run.batches[run.next];
  const scope = { ...current, all: false, branchIds: run.branches };
  const [allowed] = await workableBatches(db, scope, batch.id);
  if (!allowed) throw new UserError("The batch is no longer available. Ask for a new report.");
  const { doc, names } = await studentDocument({ db, scope, now: new Date(), ip: "" }, batch, run.month);
  const [branch] = await db.select().from(centres).where(eq(centres.id, allowed.branchId));
  const brand = await letterhead(db, branch.id);
  const { pdf } = await import("./pdf");
  const { bytes, parts } = await pdf({ ...doc, ...brand, centre: [branch.name, branch.phone].map(cleanHeader).filter(Boolean).join("  ·  "), address: cleanHeader(branch.address) });
  if (parts !== names.length) throw new UserError("A student report exceeds one page. Check the letterhead and test titles.");
  batch.count = names.length;
  const saved = await db.transaction(async tx => {
    const updated = await tx.update(work).set({ data: { ...run, updated: Date.now(), version: run.version + 1, next: run.next + 1 } })
      .where(version(id, run)).returning({ id: work.id });
    if (!updated.length) return false;
    await tx.insert(work).values({ userId, branchId, kind, ref: id + ":" + run.next, data: { pdf: bytes.toString("base64"), names } });
    return true;
  });
  return saved && run.next + 1 < run.batches.length;
}

// Next keeps this work alive after the response, including when the owner closes the tab.
// A terminated instance can restart at the first unfinished batch from the progress link.
export async function scheduleReports(db: DB, id: string, userId: string) {
  const { after } = await import("next/server");
  after(() => runReports(db, id, userId));
}

export async function runReports(db: DB, id: string, userId: string) {
  const deadline = Date.now() + 35_000;
  while (Date.now() < deadline && await runBatch(db, id, userId)) {
    // Leave the connection and event loop free for interactive requests between batches.
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

export async function reportsPage(db: DB, scope: Scope, id: string, batch: string | null, action?: string, zip = false) {
  const state = await lookup(db, scope, id);
  if (!state) return null;
  const { run } = state;
  const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
  const done = run.next === (run.print?.count ?? run.batches.length);
  if (run.print && batch !== null) {
    if (batch !== "all" || !done || zip) return null;
    return (await import("./download")).download(db, scope, id, false);
  }
  if (batch !== null) {
    if (!/^\d+$/.test(batch) || +batch >= run.next) return null;
    const [row] = await db.select({ data: work.data }).from(work).where(and(eq(work.kind, kind),
      eq(work.ref, id + ":" + batch), eq(work.userId, scope.userId)));
    if (!row) return null;
    const pack = row.data as Pack;
    if (!pack.pdf) return null;
    const bytes = Buffer.from(pack.pdf, "base64");
    const body = zip ? await separate(bytes, pack.names) : bytes;
    return new Response(new Uint8Array(body), { headers: {
      ...headers, "Content-Type": zip ? "application/zip" : "application/pdf",
      "Content-Disposition": 'attachment; filename="Reports-' + run.month + '-' + (+batch + 1) + (zip ? '.zip"' : '.pdf"'),
    } });
  }
  if (action && !done && ["stop", "continue"].includes(action) && run.paused !== (action === "stop")) {
    const paused = action === "stop";
    // Update the live row so a Stop arriving while a batch is committed keeps that PDF.
    await db.update(work).set({ data: sql`data || jsonb_build_object('paused', ${paused}::boolean, 'failed', null,
      'version', (data->>'version')::int + 1, 'updated', ${Date.now()}::bigint)` })
      .where(and(eq(work.ref, id), eq(work.kind, kind), eq(work.userId, scope.userId)));
    return new Response(null, { status: 303, headers: { ...headers, Location: "/api/assistant/files/" + id + "?view=1" } });
  }
  if (!done && !run.paused && Date.now() - run.updated > 60_000) await scheduleReports(db, id, scope.userId);
  const ready = run.batches.slice(0, run.next);
  const sum = (groups: Run["batches"]) => groups.reduce((n, b) => n + b.count, 0);
  const control = run.paused ? "continue" : "stop";
  const progress = run.print ? `${run.next} of ${run.print.count} pages ready` : `${sum(ready)} of ${sum(run.batches)} reports ready`;
  const links = run.print ? done ? '<a href="?batch=all">Download PDF</a>' : "" : `<h2>Batch downloads</h2><ol>${ready.map((b, i) => `<li><a href="?batch=${i}">${escape(b.name)} · ${b.count} reports (PDF)</a> <a href="?batch=${i}&amp;zip=1">Separate files (ZIP)</a></li>`).join("")}</ol>`;
  return new Response(page(run.print?.title ?? "Student reports · " + run.month, `<p>${progress}${run.paused ? " · Paused" : ""}</p>
    ${run.failed ? "<p>" + escape(run.failed) + " Completed pages are saved.</p>" : ""}
    <progress value="${run.next}" max="${run.print?.count ?? run.batches.length}"></progress>
    ${done ? "" : `<form method="post"><button name="action" value="${control}">${run.paused ? "Continue" : "Stop"}</button></form>`}
    ${links}`,
  !done && !run.paused), { headers: { ...headers, "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'self'" } });
}
