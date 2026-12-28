import { z } from "zod";
import { addDays, formatDate, todayIST } from "@/lib/money";
import { UserError } from "@/lib/errors";
import { matchesTest } from "./paper";
import { listTests } from "@/server/tests";
import { toolsFor, type ToolCtx } from "../tools";
import { WorkResults } from "../work";
import { fileSpec, type fileRequest } from "./spec";

type Request = z.infer<typeof fileRequest>;

export async function records(ctx: ToolCtx, dataset: string, params: Record<string, unknown>) {
  const tool = toolsFor(ctx.scope.role).find(t => t.name === "query_data");
  if (!tool) throw new UserError("You do not have access to these records.");
  const results = new WorkResults();
  const answer = await tool.prepare({ ...ctx, results }, tool.schema.parse({ dataset, ...params }));
  const result = results.all()[0];
  if (answer.kind !== "answer" || !result) throw new UserError("Could not read " + dataset + " for this report.");
  return result;
}

export async function preset(ctx: ToolCtx, request: Request) {
  const { preset, batch, test } = request;
  const date = request.date ?? todayIST(ctx.now);
  const results = new WorkResults();
  const build = (title: string, blocks: unknown[], format = "xlsx", options = {}) => ({
    results, spec: fileSpec.parse({ format: request.format ?? format, title, blocks, ...options }),
  });
  const filter = (column: string, value: string) => ({ column, op: "is", value });
  const read = async (dataset: string, options: Record<string, unknown>) => {
    const r = await records(ctx, dataset, options);
    if (!r.rows.length) throw new UserError("No matching " + dataset.replaceAll("_", " ") + " records for this period.");
    return results.add(r).ref;
  };
  if (preset === "previous_answer") return (await import("./previous")).previousAnswer(ctx);
  if (preset === "homework_list") {
    const columns = ["title", "due_date"];
    const ref = await read("homework", { columns });
    return build("Homework and deadlines", [{ type: "table", ref, columns, sort_by: "due_date" }], "pdf");
  }
  if (preset === "id_cards") {
    if (!batch) throw new UserError("Choose a batch for the ID cards.");
    const columns = ["student", "batch"];
    const ref = await read("enrolments", { columns, filters: [filter("batch", batch), filter("status", "active")] });
    return build(batch + " ID cards", [{ type: "table", ref, columns }], "pdf");
  }
  if (preset === "dues_by_batch" || preset === "balance_letters") {
    const ref = await read("fees", { filters: batch ? [filter("batch", batch)] : [] });
    if (preset === "balance_letters") return build("Fee reminders", [{ type: "balance_reminders", ref }], "pdf", { half_page: request.half_page });
    return build("Outstanding fees by batch", [{ type: "dues_by_batch", ref }]);
  }
  if (preset === "fee_statement") {
    const family = ctx.scope.role === "parent" || ctx.scope.role === "student";
    const columns = [...family ? [] : ["student"], "batch", "total", "paid", "balance", "overdue"];
    const ref = await read("fees", { columns, filters: batch ? [filter("batch", batch)] : [] });
    return build("Fee statement", [{ type: "table", ref, columns }], family ? "pdf" : "xlsx");
  }
  if (preset === "parents_meeting") return build("Parents’ meeting", [{ type: "parents_meeting", date: request.date }], "pptx");
  if (preset === "wall_ranks" && (ctx.scope.role === "student" || ctx.scope.role === "parent")) {
    const columns = ["test", "date", "score", "maximum", "rank"];
    const ref = await read("results", { columns, filters: test ? [filter("test", test)] : [] });
    return build("My released results", [{ type: "table", ref, columns }], "pdf");
  }
  if (preset === "wall_ranks" || preset === "winner_certificates") {
    const tests = (await listTests(ctx.db, ctx.scope, ctx.now)).filter(t => t.resultsPublished && t.phase === "closed" &&
      (!batch || t.batchName.toLowerCase() === batch.toLowerCase()) &&
      (!test || matchesTest(t, test)));
    if (tests.length !== 1) throw new UserError("Choose one released test by batch and title or test ID.");
    const t = tests[0];
    const awards = preset === "winner_certificates";
    const columns = awards ? ["student", "test", "test_id", "rank"] : ["rank", "student", "score", "maximum"];
    const ref = await read("test_results", { columns, filters: [filter("test_id", t.id)], from: todayIST(t.endsAt), to: todayIST(t.endsAt) });
    if (awards) return build("Certificate of achievement", [{ type: "table", ref, max_rank: 1 }], "pdf", { layout: "certificate" });
    return build(t.batchName + " · " + t.title, [{ type: "table", ref, columns, sort_by: "rank", caption: "Rank list" }], "pdf", { one_page: true });
  }
  if (preset === "week_timetable") {
    if (!batch) throw new UserError("Choose the batch for the timetable.");
    const from = addDays(date, -((new Date(date).getUTCDay() + 6) % 7));
    const ref = await read("classes", { from, to: addDays(from, 6), filters: [filter("batch", batch)] });
    return build(batch + (ctx.scope.role === "teacher" ? " · My timetable" : " timetable"), [{ type: "table", ref, sort_by: "date",
      columns: ["date", "start", "end", "subject", "teacher", "room", "status"] }], "pdf", { landscape: true });
  }
  const from = date.slice(0, 8) + "01";
  const last = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const today = todayIST(ctx.now);
  const to = last < today ? last : today;
  if (preset === "salary_sheet") {
    if (ctx.scope.role !== "super_admin" && ctx.scope.role !== "branch_admin") throw new UserError("Only centre managers can make salary sheets.");
    const ref = await read("teacher_work", { from, to, columns: ["teacher", "taken", "covered"] });
    const detail = await read("classes", { from, to, filters: [filter("status", "completed")] });
    return build("Teacher salary sheet", [
      { type: "table", ref, caption: "Classes taken", columns: ["teacher", "taken", "covered"], blank_columns: ["Rate per class", "Pay", "Signature"] },
      { type: "table", ref: detail, caption: "Completed classes", columns: ["teacher", "date", "batch", "subject", "start", "end"], sort_by: "teacher" },
    ]);
  }
  if (preset === "centre_report") return build("Centre report", [{ type: "centre_report", date: request.date }], "pdf");
  const cash = preset === "cash_day";
  const ref = await read("payments", cash ? { from: date, to: date, filters: [filter("mode", "cash")] } : { from, to });
  return build(cash ? "Cash desk · " + formatDate(date) : "Fee register", [{ type: "daily_receipts", ref }]);
}
