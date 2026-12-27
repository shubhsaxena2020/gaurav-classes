import { and, eq, inArray, isNull, lte } from "drizzle-orm";
import { tests } from "@/db/schema";
import { UserError } from "@/lib/errors";
import { branchCond } from "@/server/scope";
import type { ToolCtx } from "../tools";
import type { Spec } from "./spec";

// An award is a record, even if the model supplied fields instead of the result reference.
export async function award(ctx: ToolCtx, spec: Spec): Promise<Spec> {
  if (spec.layout !== "certificate" && !/certificate/i.test(spec.title)) return spec;
  const table = spec.blocks.find(b => b.type === "table");
  const results = ctx.results?.all().filter(r => r.source.tool === "query_data" && r.source.args.dataset === "test_results") ?? [];
  const source = table ? results.find(r => r.ref === table.ref.toUpperCase()) : results.at(-1);
  const ranked = /\b(rank|toppers?|highest|merit|winners?)\b/i.test([ctx.userText, spec.title].join(" "));
  if (!source && !ranked) return spec;
  if (!source?.rows.length || !source.rows.every(row => row.student && row.test && row.test_id && Number(row.rank) > 0))
    throw new UserError("Read the released test results with student, test, test_id and rank. Use the winners' table for the certificate.");
  const ids = [...new Set(source.rows.map(r => String(r.test_id)))];
  const published = await ctx.db.select({ id: tests.id }).from(tests).where(and(branchCond(ctx.scope, tests.branchId),
    inArray(tests.id, ids), eq(tests.status, "published"), isNull(tests.deletedAt), lte(tests.endsAt, ctx.now), lte(tests.resultsPublishedAt, ctx.now)));
  if (published.length !== ids.length) throw new UserError("Choose a test whose results have been released.");
  if (ranked && !table && source.rows.some(r => Number(r.rank) !== 1))
    throw new UserError("Filter the results to the requested ranks and use a table for the certificate.");
  return { ...spec, title: "Certificate of achievement", layout: "certificate", landscape: spec.landscape ?? true,
    blocks: [{ type: "table", ref: source.ref, columns: ["student", "test", "rank"] }] };
}
