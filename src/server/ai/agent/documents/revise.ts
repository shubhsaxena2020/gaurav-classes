import { and, inArray, isNull } from "drizzle-orm";
import { students } from "@/db/schema";
import { AuthzError, UserError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { branchCond } from "@/server/scope";
import type { ToolCtx } from "../tools";
import { WorkResults } from "../work";
import { replay } from "./replay";
import { fileRequest, fileSpec, type Spec } from "./spec";
import type { z } from "zod";

type Request = z.infer<typeof fileRequest>;

export async function revise(ctx: ToolCtx, request: Request) {
  const { edit, formats, blocks, ...options } = request;
  const saved = await replay(ctx, undefined, edit?.target);
  const { results, spec } = saved;
  const change = edit ?? {};
  if (blocks?.length && !options.slide_limit) delete spec.slide_limit;
  const table = spec.blocks.find(b => b.type === "table");
  if (Object.keys(change).some(k => k !== "target")) {
    if (!table) throw new UserError("Choose a file with a records table to change its columns or order.");
    const source = results.get(table.ref)!;
    const remove = new Set(change.remove_columns?.map(s => s.toLowerCase()));
    const keep = (k: string) => !remove.has(k.toLowerCase()) && !remove.has(source.columns.find(c => c.key === k)?.label.toLowerCase() ?? "");
    const columns = table.columns ?? source.columns.map(c => c.key);
    const signatures = change.add_columns?.filter(k => table.register_month && /signature$/i.test(k)) ?? [];
    if (signatures.length) spec.blocks.push({ type: "signatures", labels: signatures });
    const added = change.add_columns?.filter(k => !signatures.includes(k)) ?? [];
    const writeIn = added.filter(k => /^(signature|remarks?|notes?|follow[ _-]?up[ _-]?date|book|received by|photo)$/i.test(k)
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
  for (const b of structuredClone(blocks ?? [])) {
    if ("ref" in b) b.ref = append(b.ref);
    if (b.type === "stats") for (const item of b.items) item.ref = append(item.ref);
    spec.blocks.push(b);
  }
  return { results, userNumbers: saved.userNumbers, edition: saved.edition,
    spec: fileSpec.parse({ ...spec, ...options, format: formats?.[0] ?? options.format ?? spec.format }) };
}

// Contact numbers are read for the export only. They never enter the model's result cache.
export async function fileResults(ctx: ToolCtx, spec: Spec) {
  const results = new WorkResults();
  for (const r of ctx.results?.all() ?? []) results.restore(r);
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
