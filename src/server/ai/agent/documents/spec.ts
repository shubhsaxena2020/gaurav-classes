import { z } from "zod";
import { UserError } from "@/lib/errors";
import { formatDate, formatINR, isRealDate, todayIST } from "@/lib/money";
import type { Cell, CellType, Column, WorkResult, WorkResults } from "../work";
import { templates, officeBlocks } from "./templates";

const short = z.string().trim().min(1).max(180);
const ref = z.string().trim().regex(/^R\d+$/i);
const kinds = z.enum(["bar", "line", "donut", "stacked"]);
const stat = z.strictObject({ label: short, ref, measure: short.describe("count, sum:column, avg:column, min:column or max:column") });
export const formats = z.enum(["pdf", "xlsx", "docx", "pptx", "csv"]);
export type Format = z.infer<typeof formats>;
export const fileSpec = z.strictObject({
  format: formats, title: short, subtitle: z.string().max(400).optional(),
  blocks: z.array(z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("heading"), text: short }),
    z.strictObject({ type: z.literal("paragraph"), text: z.string().max(8000) }),
    z.strictObject({ type: z.literal("list"), items: z.array(z.string().max(800)).min(1).max(100) }),
    z.strictObject({ type: z.literal("table"), ref, columns: z.array(short).min(1).max(32).optional(), caption: short.optional() }),
    z.strictObject({ type: z.literal("chart"), ref, kind: kinds, label: short, values: z.array(short).min(1).max(6) }),
    z.strictObject({ type: z.literal("stats"), items: z.array(stat).min(1).max(24) }),
    z.strictObject({ type: z.literal("person_report"), ref }),
    z.strictObject({ type: z.enum(templates), ref }),
    z.strictObject({ type: z.literal("parents_meeting") }),
    z.strictObject({ type: z.literal("questions"), test: short.describe("Saved test title or ID"), with_answers: z.boolean().optional().describe("Also deliver a separate answer key. Never puts answers in the paper."),
      sets: z.array(z.enum(["A", "B", "C"])).min(1).max(3).optional(),
      answer_sheet: z.boolean().optional(), key_only: z.boolean().optional().describe("Make a separate staff answer key with solutions") }),
    z.strictObject({ type: z.literal("page_break") }),
  ])).min(1).max(80),
});
export type Spec = z.infer<typeof fileSpec>;
type Input = Spec["blocks"][number];
export type Questions = Extract<Input, { type: "questions" }>;
export type Paper = { type: "paper"; title: string; minutes: number; marks: number; sheet?: boolean; keyOnly?: boolean; penalty: string;
  questions: { section: string; stem: string; options: string[]; solution?: string }[] };
export type Grid = { type: "table" | "chart"; title: string; basis: string; columns: Column[]; rows: Cell[][]; kind?: z.infer<typeof kinds>; register?: boolean };
export type Stat = { label: string; value: Cell; unit: CellType };
export type Block = Exclude<Input, { ref: string } | { type: "stats" | "questions" | "parents_meeting" }> | Grid | { type: "stats"; items: Stat[] } | Paper;
export type DocumentSpec = { title: string; subtitle?: string; date: string; blocks: Block[] };
export type Output = { bytes: Buffer; parts?: number };
export const centre = "Gaurav Classes";
const month = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
export function readableMonths(text: string) {
  return text.replace(/\b\d{4}-(?:0[1-9]|1[0-2])\b(?!-\d)/g, s => month.format(new Date(s + "-01T00:00:00Z")));
}
export function chartKind(kind: Grid["kind"], labels: Cell[], column?: Column) {
  if (kind !== "line" || column?.type === "date" || /^(month|year|week|weekday|hour|quarter|time)$/i.test(column?.key ?? "")) return kind;
  return labels.every(v => /^(?:\d{4}(?:-\d\d(?:-\d\d)?)?|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*(?: \d{4})?|\d{1,2} [A-Z][a-z]{2} \d{4})$/.test(String(v))) ? kind : "bar";
}
export function cellValue(value: Cell, column: Column): Cell {
  if (typeof value !== "string" || column.type !== "text") return value;
  if (column.key === "mode" && value.toLowerCase() === "upi") return "UPI";
  if (["mode", "kind", "role", "status", "covered"].includes(column.key)) return value.charAt(0).toUpperCase() + value.slice(1);
  return readableMonths(value);
}
export const numeric = (type: CellType) => type === "number" || type === "percent" || type === "rupees";
export function display(v: Cell, type: CellType) {
  if (v == null) return "—";
  if (typeof v === "number") {
    if (type === "rupees") return formatINR(Math.round(v * 100));
    return v.toLocaleString("en-IN", { maximumFractionDigits: 4 }) + (type === "percent" ? "%" : "");
  }
  return type === "date" && isRealDate(v) ? formatDate(v) : v;
}

function column(r: WorkResult, key: string) {
  const c = r.columns.find(c => c.key === key) ?? r.columns.find(c => c.label.toLowerCase() === key.toLowerCase());
  if (!c) throw new UserError("Choose a column from " + r.ref + ". Available columns are " + r.columns.map(c => c.key).join(", ") + ".");
  return c;
}

function measure(r: WorkResult, { label, measure }: z.infer<typeof stat>): Stat {
  if (measure === "count") return { label, value: r.rows.length, unit: "number" };
  const match = /^(sum|avg|min|max)(?::|\s+|\()(.+?)\)?$/.exec(measure);
  const c = column(r, match?.[2] ?? measure);
  if (!numeric(c.type)) throw new UserError("Choose a numeric column for " + label + ".");
  const values = r.rows.map(row => row[c.key]).filter((n): n is number => typeof n === "number");
  const scale = c.type === "rupees" ? 100 : 1;
  const sum = values.reduce((s, n) => s + (scale === 100 ? Math.round(n * scale) : n), 0) / scale;
  const op = match?.[1] ?? "sum";
  const value = op === "sum" ? sum : !values.length ? null : op === "avg" ? sum / values.length
    : values.reduce((a, b) => op === "max" ? Math.max(a, b) : Math.min(a, b));
  return { label, unit: c.type, value };
}

export function grid(r: WorkResult, columns = r.columns, title = r.title, kind?: Grid["kind"]): Grid {
  if (!columns.length || columns.length > 32 || r.rows.length * columns.length > 100000)
    throw new UserError("Choose fewer columns or a shorter reporting period.");
  if (kind) {
    const units = new Set(columns.slice(1).map(c => c.type));
    if (units.size !== 1 || !numeric(columns[1].type) || (kind === "donut" && columns.length !== 2))
      throw new UserError("Use numeric series of one unit and only one series for a doughnut.");
    if (r.rows.length > 60) throw new UserError("Group the results into at most 60 chart labels, or use a table.");
  }
  const rows = r.rows.map(row => columns.map(c => cellValue(row[c.key] ?? null, c)));
  if (kind && rows.some(row => row.slice(1).some(v => typeof v !== "number" || (kind === "donut" && v < 0))))
    throw new UserError("Exclude missing values and use non-negative amounts for a doughnut.");
  return { type: kind ? "chart" : "table", title: readableMonths(title), basis: readableMonths(r.basis), columns, rows,
    kind: kind && chartKind(kind, rows.map(r => r[0]), columns[0]) };
}

export async function resolveSpec(spec: Spec, results: WorkResults, now: Date, paper: (q: Questions) => Promise<Paper>,
  person?: (r: WorkResult) => Promise<Block[]>): Promise<DocumentSpec> {
  const get = (ref: string) => {
    const r = results.get(ref);
    if (!r) throw new UserError("Read the records again before using " + ref + ".");
    return r;
  };
  const blocks: Block[] = [];
  let budget = 4 * 1024 * 1024;
  const add = (b: Block) => {
    budget -= Buffer.byteLength(JSON.stringify(b));
    if (budget < 0 || blocks.length >= 5000) throw new UserError("Split this report into smaller files.");
    blocks.push(b);
  };
  for (const b of spec.blocks) {
    switch (b.type) {
      case "parents_meeting": throw new UserError("Choose PowerPoint for the parents' meeting.");
      case "attendance_register": case "daily_receipts": case "marksheet": case "fee_reminders":
        for (const block of officeBlocks(b.type, get(b.ref), spec.format)) {
          if (block.type === "table") {
            block.title = readableMonths(block.title);
            block.rows = block.rows.map(row => row.map((v, i) => cellValue(v, block.columns[i])));
          }
          add(block);
        }
        break;
      case "table": {
        const r = get(b.ref);
        add(grid(r, b.columns?.map(k => column(r, k)), b.caption));
        break;
      }
      case "chart": {
        const r = get(b.ref);
        add(grid(r, [b.label, ...b.values].map(k => column(r, k)), r.title, b.kind));
        break;
      }
      case "stats": add({ type: "stats", items: b.items.map(s => measure(get(s.ref), s)) }); break;
      case "person_report": {
        const r = get(b.ref);
        if (r.source.tool !== "person_report") throw new UserError("Look up this person with person_report first.");
        // Each section has its own table argument. Never join two different people's records.
        const { name, kind } = r.source.args;
        const related = results.all().filter(x => x.source.tool === "person_report" && x.source.args.name === name &&
          x.source.args.kind === kind && x.asOf === r.asOf);
        if (person) {
          // A follow-up can restore just one reference from the original report.
          for (const block of await person(r)) add(block);
        } else {
          for (const section of related) add(grid(section));
        }
        break;
      }
      case "questions":
        if (!["docx", "pdf"].includes(spec.format)) throw new UserError("Choose PDF or Word for a test paper.");
        if (spec.blocks.length !== 1) throw new UserError("Use one questions block per file. Make a separate answer key.");
        for (const set of new Set(b.sets ?? ["A"] as const)) {
          if (blocks.length) add({ type: "page_break" });
          add(await paper({ ...b, sets: [set] }));
        }
        break;
      default: add(b);
    }
  }
  const first = blocks[0];
  return { title: first?.type === "paper" ? (first.keyOnly ? "Answer key and solutions" : "Question paper") : spec.title,
    subtitle: first?.type === "paper" ? undefined : spec.subtitle, date: formatDate(todayIST(now)), blocks };
}

export function lines(b: Extract<Block, { type: "heading" | "paragraph" | "list" }>) {
  return b.type === "list" ? b.items.map(i => "•  " + i) : [b.text];
}
export const labels = (g: Grid) => g.columns.map(c => c.label);
export const cells = (g: Grid, row: Cell[]) => row.map((v, i) => display(v, g.columns[i].type));
export const empty = "No matching records.";
