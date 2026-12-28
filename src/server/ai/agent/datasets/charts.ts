import { internalId } from "../work";
import { z } from "zod";
import { UserError } from "@/lib/errors";
import { formatINR } from "@/lib/money";
import type { ChartCard } from "../events";
import { defineTool, registerTool, type ToolCtx } from "../tools";
import type { Column } from "../work";
import { sum } from "./base";
import { compare, findColumn, numeric, sort } from "./query";

function result(ctx: ToolCtx, ref: string) {
  const data = ctx.results?.get(ref);
  if (!data) throw new UserError("Read the data first. Available references are " + (ctx.results?.all().map(r => r.ref).join(", ") || "none") + ".");
  return data;
}
function valueColumn(columns: Column[], name: string) {
  const c = findColumn(columns, name);
  if (!numeric(c)) throw new UserError("Choose a numeric column from " + columns.filter(numeric).map(c => c.key).join(", ") + ".");
  return c;
}

const chart = z.strictObject({
  ref: z.string(), kind: z.enum(["bar", "line", "donut", "stacked"]), label: z.string(),
  values: z.array(z.string()).min(1).max(6), sort: sort.optional(), top: z.number().int().positive().optional(),
});
registerTool(defineTool({
  name: "make_chart", perm: "assistant.use", kind: "read", untrustedText: true, schema: chart,
  description: "Chart an existing result ref. Choose label and values from its columns. Group repeated labels with query_data first. Top keeps the largest values and combines the rest as Others.",
  async prepare(ctx, a) {
    const data = result(ctx, a.ref);
    const label = findColumn(data.columns, a.label);
    if (internalId(label)) throw new UserError("Choose a name or date for the chart labels.");
    const values = a.values.map(k => valueColumn(data.columns, k));
    const type = values[0].type;
    if (values.some(c => c.type !== type)) throw new UserError("Use one unit per chart.");
    const unit = type === "rupees" || type === "percent" ? type : "count";
    const rows = [...data.rows];
    if (!rows.length) throw new UserError("No recorded figures to chart.");
    if (rows.some(r => r[label.key] == null || values.some(c => typeof r[c.key] !== "number")))
      throw new UserError("Some labels or values are not recorded. Filter to recorded figures first.");
    if (new Set(rows.map(r => r[label.key])).size !== rows.length) throw new UserError("Labels repeat. Group by " + label.key + " before charting.");
    if (a.kind === "donut" && values.some(c => rows.some(r => Number(r[c.key]) < 0) || !rows.some(r => Number(r[c.key]) > 0)))
      throw new UserError("A donut needs non-negative values and a positive total.");
    const dates = label.type === "date" || rows.every(r => /^\d{4}-\d{2}(-\d{2})?$/.test(String(r[label.key])));
    const kind = dates ? "line" : a.kind === "line" && !dates ? "bar" : a.kind;
    const cap = kind === "donut" ? 6 : kind === "line" ? 62 : kind === "stacked" ? 8 : Math.floor(8 / values.length);
    if (cap === 1 && rows.length > 8) throw new UserError("Choose up to four measures for a comparison.");
    const limit = dates || rows.length <= 8 ? rows.length : Math.min(a.top ?? cap, kind !== "line" && rows.length > cap ? cap - 1 : cap);
    const additive = unit !== "percent" && !values.some(c => /^(avg_|min_|max_|rank$|batch_average$|rating$)/.test(c.key));
    const weights = data.lessonCounts && values.length===1 && ["percent","weighted_percent"].includes(values[0].key)
      ? new Map(rows.map((r,i)=>[r,data.lessonCounts![i]])) : undefined;
    if (!additive && ((!weights && rows.length > limit) || kind === "donut" || kind === "stacked"))
      throw new UserError("These figures cannot be added. Use a bar or line chart with a smaller range.");
    const key = a.sort ? findColumn(data.columns, a.sort.column).key : values[0].key;
    if (!dates && (a.sort || rows.length > limit)) rows.sort((aRow, bRow) => compare(aRow[key], bRow[key]) * (a.sort?.direction === "asc" ? 1 : -1));
    const kept = rows.slice(0, limit), rest = rows.slice(limit);
    if (dates) kept.sort((x, y) => compare(x[label.key], y[label.key]));
    const labels = kept.map(r => String(r[label.key]));
    if (rest.length) labels.push("Others");
    const series = values.map(c => {
      const points = kept.map(r => Number(r[c.key]));
      if (rest.length && weights) {
        let classes=0, absent=0;
        for (const row of rest) {
          const [n,a] = weights.get(row)!;
          classes+=n;
          absent+=a;
        }
        if (!(classes>0)) throw new UserError("No counted lessons for the remaining batches.");
        points.push(Math.round(1000*(classes-absent)/classes)/10);
      } else if (rest.length) points.push(sum(rest.map(r => Number(r[c.key])), type));
      return { name: c.label, values: points };
    });
    const total = series.map(s => {
      const n = sum(s.values, type);
      return s.name + " " + (type === "rupees" ? formatINR(Math.round(n * 100)) : n.toLocaleString("en-IN", { maximumFractionDigits: 6 }));
    });
    const note = rows.length.toLocaleString("en-IN") + " records. " + (additive ? "Total " + total.join(", ") : rows.length + " recorded values per series") + ". " + data.basis;
    const first = values[0], peak = rows.reduce((best,r) => Number(r[first.key]) > Number(best[first.key]) ? r : best);
    const high = Number(peak[first.key]);
    const amount = type === "rupees" ? formatINR(Math.round(high*100)) : high.toLocaleString("en-IN",{maximumFractionDigits:2}) + (type === "percent" ? "%" : "");
    const title = first.label + " reached " + amount + " · " + peak[label.key];
    const card: ChartCard = { type: "chart", title, unit, kind,
      labels, series, note, asOf: data.asOf, source: { tool: "make_chart", args: { ...a, input: data.source } } };
    return { kind: "answer", card, model: { ref: data.ref, title: card.title, unit, note, labels, series } };
  },
}));

const operand = z.union([z.number(), z.strictObject({ ref: z.string(), column: z.string() })]);
registerTool(defineTool({
  name: "calculate", perm: "assistant.use", kind: "read",
  description: "Calculate with numbers or sums of entire numeric ref columns. Difference is first minus second, percentage_change is old to new, share is part divided by whole as a percentage.",
  schema: z.strictObject({ operation: z.enum(["sum", "difference", "average", "product", "divide", "percentage_change", "share"]), values: z.array(operand).min(1) }),
  async prepare(ctx, a) {
    const types = new Set<Column["type"]>();
    const numbers = a.values.map(v => {
      if (typeof v === "number") return v;
      const data = result(ctx, v.ref);
      const c = valueColumn(data.columns, v.column);
      types.add(c.type);
      const ns = data.rows.map(r => r[c.key]).filter((n): n is number => typeof n === "number");
      if (!ns.length) throw new UserError("No figures recorded in " + c.label + ".");
      return sum(ns, c.type);
    });
    if (types.size > 1) throw new UserError("Choose columns with the same unit.");
    if (!["sum", "average", "product"].includes(a.operation) && numbers.length !== 2) throw new UserError("Use exactly two values.");
    const unit = [...types][0] ?? "number";
    const scale = unit === "rupees" ? 100 : 1;
    const [x, y] = numbers.map(n => scale === 100 ? Math.round(n * 100) : n);
    if ((["share", "divide"].includes(a.operation) && !y) || (a.operation === "percentage_change" && !x)) throw new UserError("The denominator is zero.");
    const value = a.operation === "sum" ? sum(numbers, unit) : a.operation === "difference" ? (x - y) / scale
      : a.operation === "average" ? sum(numbers, unit) / numbers.length : a.operation === "divide" ? x / y
      : a.operation === "product" ? numbers.reduce((p, n) => p * n, 1)
      : a.operation === "share" ? x * 100 / y : (y - x) * 100 / Math.abs(x);
    if (!Number.isFinite(value)) throw new UserError("The result is outside the supported number range.");
    return { kind: "answer", model: { value, operation: a.operation, unit: ["share", "percentage_change"].includes(a.operation) ? "percent" : unit } };
  },
}));
