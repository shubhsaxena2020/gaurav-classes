import { and, inArray, isNull } from "drizzle-orm";
import { students } from "@/db/schema";
import { AuthzError, UserError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { branchCond } from "@/server/scope";
import type { ToolCtx } from "../tools";
import { datasetsFor } from "../data";
import { WorkResults } from "../work";
import { records } from "./presets";
import { replay } from "./replay";
import { fileRequest, fileSpec, type Spec } from "./spec";
import type { z } from "zod";

type Request = z.infer<typeof fileRequest>;

export async function revise(ctx: ToolCtx, request: Request) {
  const { edit, formats, blocks, ...options } = request;
  const saved = await replay(ctx, undefined, edit?.target, edit?.month);
  const { results, spec } = saved;
  const change = edit ?? {};
  if (blocks?.length && !options.slide_limit) delete spec.slide_limit;
  if (spec.blocks[0]?.type === "daily_receipts" && (change.add_columns || change.batch || change.sort_by))
    spec.blocks[0] = { type: "table", ref: spec.blocks[0].ref, columns: ["date", "receipt", "student", "batch", "mode", "received", "refunded", "net"] };
  if (change.chart_first) {
    const index = spec.blocks.findIndex(b => b.type === "chart");
    if (index < 0) throw new UserError("Choose a file that already has a chart.");
    spec.blocks.unshift(...spec.blocks.splice(index, 1));
  }
  const table = spec.blocks.find(b => b.type === "table");
  if (change.add_columns || change.remove_columns || change.batch || change.sort_by || change.unpaid_only || change.exclude_students) {
    if (!table) throw new UserError("Choose a file with a records table to change its columns or order.");
    const source = results.get(table.ref)!;
    if (change.batch) {
      if (spec.blocks.length !== 1 || source.source.tool !== "query_data" || source.source.args.measures)
        throw new UserError("Choose one ungrouped batch table for this edit.");
      const batches = [...new Set(source.rows.map(row => String(row.batch ?? "")).filter(Boolean))];
      const value = change.batch.trim().toLowerCase();
      const exact = batches.find(b => b.toLowerCase() === value);
      const choices = exact ? [exact] : batches.filter(b => b.toLowerCase().startsWith(value + " "));
      if (!choices.length) {
        const partial = batches.filter(b => b.toLowerCase().includes(value));
        if (partial.length !== 1) throw new UserError("Choose one batch from this file by its full name.");
        choices.push(partial[0]);
      }
      source.rows = source.rows.filter(row => choices.includes(String(row.batch)));
      const args = source.source.args;
      const filters = Array.isArray(args.filters) ? args.filters.filter(f => f.column !== "batch") : [];
      args.filters = [...filters, choices.length === 1 ? { column: "batch", op: "is", value: choices[0] }
        : { column: "batch", op: "in", value: choices }];
      table.caption = choices.join(", ");
      spec.subtitle = undefined;
    }
    if (change.exclude_students) table.exclude_students = [...(table.exclude_students ?? []), ...change.exclude_students];
    const remove = new Set(change.remove_columns?.map(s => s.toLowerCase()));
    const keep = (k: string) => !remove.has(k.toLowerCase()) && !remove.has(source.columns.find(c => c.key === k)?.label.toLowerCase() ?? "");
    const columns = table.columns ?? source.columns.map(c => c.key);
    const signatures = change.add_columns?.filter(k => table.register_month && /signature$/i.test(k)) ?? [];
    if (signatures.length) spec.blocks.push({ type: "signatures", labels: signatures });
    const added = change.add_columns?.filter(k => !signatures.includes(k)) ?? [];
    const writeIn = added.filter(k => /^(हस्ताक्षर|signature|remarks?|notes?|follow[ _-]?up[ _-]?date|book|received by|photo)$/i.test(k)
      && !source.columns.some(c => c.key === k));
    table.columns = [...new Set([...columns.filter(keep), ...added.filter(k => !writeIn.includes(k))])];
    const blanks = [...new Set([...(table.blank_columns ?? []).filter(keep), ...writeIn])];
    table.blank_columns = blanks.length ? blanks : undefined;
    table.unpaid_only = change.unpaid_only ?? table.unpaid_only;
    table.sort_by = change.sort_by ?? table.sort_by;
    table.descending = change.descending ?? table.descending;
  }
  // A restored R1 and this turn's R1 need not be the same result.
  const mapped = new Map<string, string>();
  const append = (ref: string) => {
    const r = ctx.results?.get(ref);
    if (!r) throw new UserError("Read the additional records first.");
    if (!mapped.has(ref)) mapped.set(ref, results.add(r).ref);
    return mapped.get(ref)!;
  };
  // A month edit reuses its original projection and fresh read. A repeated
  // table from the current turn can still refer to last month's records.
  const repeated = change.month && table && blocks?.length === 1 && blocks[0].type === "table";
  for (const b of structuredClone(repeated ? [] : blocks ?? [])) {
    if ("ref" in b) b.ref = append(b.ref);
    if (b.type === "stats") for (const item of b.items) item.ref = append(item.ref);
    spec.blocks.push(b);
  }
  // Empty optional arguments sent by the provider must not reset unrelated formatting.
  const supplied = Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined && v !== 0 && v !== ""));
  return { parentId: saved.fileId, results, userNumbers: saved.userNumbers, edition: saved.edition,
    spec: fileSpec.parse({ ...spec, ...supplied, format: formats?.[0] ?? options.format ?? spec.format }) };
}

// Contact numbers are read for the export only. They never enter the model's result cache.
export async function fileResults(ctx: ToolCtx, spec: Spec) {
  const results = new WorkResults();
  for (let r of ctx.results?.all() ?? []) {
    const args = r.source.args;
    const uses = spec.blocks.filter(b => "ref" in b && b.ref.toUpperCase() === r.ref);
    if (r.source.tool === "query_data" && uses.length === 1) {
      const block = uses[0];
      const filters = Array.isArray(args.filters) ? args.filters : [];
      const range = filters.find(f => f.column === "date" && f.op === "between" && Array.isArray(f.value));
      // An uploaded layout supplies its own projection. Re-read only this scoped selection, preserving all filters.
      if (block.type === "table" && spec.example?.replace && !args.measures && !args.group_by && Array.isArray(args.columns)) {
        r = { ...await records(ctx, String(args.dataset), { ...args, columns: undefined }), ref: r.ref };
      } else if (block.type === "daily_receipts" && args.dataset === "payments" && (args.measures || filters.some(f => f.column === "kind"))) {
        // The closing register accounts for both directions, retaining all date, mode and person filters.
        r = { ...await records(ctx, "payments", { from: args.from, to: args.to, period: args.period,
          filters: filters.filter(f => f.column !== "kind") }), ref: r.ref };
      } else if (block.type === "table" && args.dataset === "payments" && !args.measures &&
          spec.format === "xlsx" && !("revisionLabel" in ctx) && block.columns &&
          ["student", "mode", "received", "refunded", "net"].every(k => block.columns?.includes(k)) &&
          !block.columns.includes("receipt")) {
        // Each transaction on a closing sheet needs a reference for reconciliation.
        if (!r.columns.some(c => c.key === "receipt"))
          r = { ...await records(ctx, "payments", { ...args, columns: undefined }), ref: r.ref };
        block.columns = ["receipt", ...block.columns];
      } else if (block.type === "table" && block.register_month && args.dataset === "enrolments") {
        // The month labels the blank columns. Joining dates don't define the class roll.
        const roster = filters.filter(f => f.column !== "date");
        if (!roster.some(f => f.column === "status")) roster.push({ column: "status", op: "is", value: "active" });
        r = { ...await records(ctx, "enrolments", { columns: args.columns, filters: roster }), ref: r.ref };
      } else if (args.dataset === "classes" && !args.measures && args.period && range && block.type === "table") {
        // A session ending today would truncate an explicitly dated future timetable.
        const [from, to] = range.value;
        r = { ...await records(ctx, "classes", { ...args, period: undefined, from, to }), ref: r.ref };
      }
    }
    // A grouped name can represent several people. Join only when every row identifies one scoped student.
    if (r.source.tool === "query_data" && Array.isArray(args.group_by) && args.group_by.includes("student") &&
        !r.columns.some(c => c.key === "student_id") && uses.some(b => b.type === "table" &&
          (b.exclude_students?.length || b.columns?.includes("phone")))) {
      const detail = await records(ctx, String(args.dataset), { filters: args.filters, period: args.period, from: args.from, to: args.to });
      const students = Map.groupBy(detail.rows, row => row.student);
      const rows = r.rows.map(row => {
        const ids = new Set(students.get(row.student)?.map(item => item.student_id));
        const [id] = ids;
        if (ids.size !== 1 || typeof id !== "string") throw new UserError("Use ungrouped student records to distinguish matching names.");
        return { ...row, student_id: id };
      });
      r = { ...r, rows, columns: [...r.columns, { key: "student_id", label: "Student ID", type: "text" }] };
    }
    // Dataset descriptions instruct the model. Keep the actual dates and filters in the file.
    const instructions = r.source.tool === "query_data" &&
      datasetsFor(ctx.scope.role).find(d => d.name === r.source.args.dataset)?.description;
    const basis = instructions && r.basis.startsWith(instructions)
      ? r.basis.slice(instructions.length).replace(/^\.\s*/, "").replace(/ and \w+_id\b/g, "") : r.basis;
    const visible = basis.split(". ").filter(sentence => !/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/i.test(sentence));
    results.restore({ ...r, basis: visible.join(". ").trim().replace(/\bgt 0\b/g, "above zero") });
  }
  for (const b of spec.blocks) {
    if (b.type !== "table" || !b.columns?.some(k => k.toLowerCase() === "phone")) continue;
    if (!can(ctx.scope.role, "students.view")) throw new AuthzError();
    const r = results.get(b.ref);
    if (!r || r.columns.some(c => c.key === "phone")) continue;
    if (!r.columns.some(c => c.key === "student_id")) throw new UserError("Read the student records with student_id before adding phone numbers.");
    const ids = [...new Set(r.rows.map(row => String(row.student_id)))];
    const contacts = await ctx.db.select({ id: students.id, phone: students.phone }).from(students)
      .where(and(branchCond(ctx.scope, students.branchId), isNull(students.deletedAt), inArray(students.id, ids)));
    const phones = new Map(contacts.map(c => [c.id, c.phone]));
    results.restore({ ...r, columns: [...r.columns, { key: "phone", label: "Phone", type: "text" }],
      rows: r.rows.map(row => ({ ...row, phone: phones.get(String(row.student_id)) ?? null })) });
  }
  return results;
}
