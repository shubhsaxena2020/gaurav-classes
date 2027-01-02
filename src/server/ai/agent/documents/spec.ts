import { paymentModeEnum } from "@/db/schema";
import { evaluate } from "./formula";
import { displayDates } from "../display-text";
import { internalId } from "../work";
import { choice, unused } from "../optional";
import { compare, findColumn, sort } from "../datasets/query";
import { categoryLimit, sum } from "../datasets/base";
import { z } from "zod";
import { UserError } from "@/lib/errors";
import { formatDate, formatINR, isRealDate, todayIST } from "@/lib/money";
import type { Cell, CellType, Column, WorkResult, WorkResults } from "../work";
import { templates, officeBlocks } from "./templates";
import { printLayout, type PrintLayout } from "./stationery";

// Ignore an unselected optional group, but preserve explicit edit: {} (change format only).
function emptyGroup(value: unknown): boolean {
  if (Array.isArray(value)) return !value.length;
  if (value && typeof value === "object") return Object.values(value).every(emptyGroup);
  return value == null || value === "" || value === "auto" || value === false || value === 0;
}
const group = <T extends z.ZodType>(field: T) => z.preprocess(value => emptyGroup(value) ? undefined : value, field.optional()).optional();

const short = z.string().trim().min(1).max(180);
const labelsList = z.array(short).min(1).max(24);
const ref = z.string().trim().regex(/^R\d+$/i);
const kinds = z.enum(["bar", "line", "donut", "stacked"]);
const section = z.strictObject({ subject: short, chapter: unused(short), difficulty: choice(["easy", "medium", "hard"]), count: z.number().int().min(1).max(100),
  marks: unused(z.number().positive().max(100)), negative: z.number().min(0).max(100).optional() });
const stat = z.strictObject({ label: short, ref, measure: short.describe("count (lines of a list), count:column (different values), sum:column, avg:column, min:column or max:column. For a summary or grouped result name its column, e.g. sum:count_distinct_student") });
export const formats = z.enum(["pdf", "xlsx", "docx", "pptx", "csv"]);
export type Format = z.infer<typeof formats>;
export const fileSpec = z.strictObject({
  format: formats, title: short, subtitle: z.string().max(400).optional(),
  paper_size: choice(["A4", "legal"]), extra_margin_mm: z.number().min(0).max(20).optional(),
  one_page: z.boolean().optional().describe("Require one printable page. Prefer PDF for a handout."),
  heading_language: choice(["en", "hi"]).describe("Language of column headings only"),
  example: group(z.strictObject({
    file: unused(z.number().int().positive()), sheet: unused(z.number().int().positive()),
    header: unused(z.number().int().positive()), headings: unused(z.array(short).min(1).max(32)),
    fill: z.boolean().optional(), replace: unused(z.boolean()),
  })).describe("Match an attached example. Use read_attachment first. File, sheet and heading row start at 1. For a PDF or photo copy headings in order. For a blank xlsx or docx use fill true. For existing rows use replace true in the original docx, xlsx or pptx format. Use one ungrouped centre table with all needed columns."),
  bigger_headings: unused(z.boolean()), landscape: z.boolean().optional(), half_page: z.boolean().optional().describe("Two fee reminders per A4 page"),
  address: z.boolean().optional().describe("Include the centre address from branch settings"),
  layout: choice(["certificate", "form", "notice", "letter", "receipt", "poster"]),
  blank: z.boolean().optional().describe("Only for an explicitly requested blank timetable"),
  slide_limit: unused(z.number().int().min(2).max(200)),
  blocks: z.array(z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("heading"), text: short }),
    z.strictObject({ type: z.literal("paragraph"), text: z.string().max(8000) }),
    z.strictObject({ type: z.literal("list"), items: z.array(z.string().max(800)).min(1).max(100) }),
    z.strictObject({ type: z.literal("table"), ref, columns: unused(z.array(short).min(1).max(32)), caption: unused(short),
      register_month: unused(z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)).describe("YYYY-MM for a blank daily attendance register with names"),
      top: unused(z.number().int().positive()).describe("Keep only this many table rows after sorting. A query limit only limits the preview."),
      max_rank: unused(z.number().int().positive()).describe("Keep every student up to this rank, including ties"),
      exclude_students: unused(labelsList), blank_columns: unused(labelsList), unpaid_only: z.boolean().optional(), sort_by: unused(short), descending: z.boolean().optional() }),
    z.strictObject({ type: z.literal("fields"), labels: labelsList, values: unused(z.array(z.string().trim().max(180)).max(24)) }),
    z.strictObject({ type: z.literal("signatures"), labels: labelsList }),
    z.strictObject({ type: z.literal("blank_table"), caption: short, columns: labelsList, rows: z.number().int().min(1).max(500) }),
    z.strictObject({ type: z.literal("own_table"), caption: unused(short), columns: z.array(short).min(1).max(12),
      rows: z.array(z.array(z.union([z.string().max(300), z.number()])).max(12)).min(1).max(200),
      chart: group(z.strictObject({ kind: choice(["bar", "line", "donut", "stacked"]), label: short, values: z.array(short).min(1).max(6) }))
        .describe("Also draw a chart of this table: label is the heading of the names column, values the headings of the number columns") }),
    z.strictObject({ type: z.literal("chart"), ref, kind: kinds, label: short, values: z.array(short).min(1).max(6),
      sort: z.preprocess(v => v && typeof v === "object" && "column" in v && !v.column ? undefined : v, unused(sort)).optional(), top: unused(z.number().int().positive()) }),
    z.strictObject({ type: z.literal("stats"), items: z.array(stat).min(1).max(24) }),
    z.strictObject({ type: z.literal("person_report"), ref, for_parents: z.boolean().optional().describe("Student progress to share with a family, without staff or finance details") }),
    z.strictObject({ type: z.enum(templates), ref }),
    z.strictObject({ type: z.literal("centre_report"), date: unused(z.string().refine(isRealDate)) }),
    z.strictObject({ type: z.literal("parents_meeting"), date: unused(z.string().refine(isRealDate)).describe("Meeting date as YYYY-MM-DD when given") }),
    z.strictObject({ type: z.literal("my_progress") }).describe("Full report for the signed-in learner or linked child"),
    z.strictObject({ type: z.literal("questions"), batch: unused(short), test: unused(short).describe("Saved test title or ID"),
      bank: group(section.partial().extend({ subject: unused(short), count: unused(section.shape.count), batch: short, bilingual: z.boolean().optional().describe("Bank only, English and Hindi side by side"), pattern: choice(["SSC CGL Tier 1"]),
        sections: unused(z.array(section).min(1).max(12)), minutes: unused(z.number().int().min(1).max(600)) })),
      solutions: choice(["separate", "only"]).describe("Use separate with with_answers for three files, or only for worked solutions alone."),
      with_answers: z.boolean().optional().describe("Also deliver a separate answer key. Never puts answers in the paper."),
      sets: unused(z.array(z.enum(["A", "B", "C", "D"])).min(1).max(4)), rough_work: z.boolean().optional(),
      omr_only: unused(z.boolean()), answer_sheet: z.boolean().optional(), key_only: z.boolean().optional().describe("Make a separate staff answer key with solutions"),
      new_questions: unused(z.array(z.strictObject({ question: z.string().trim().min(1).max(600), options: z.array(z.string().trim().min(1).max(200)).length(4),
        answer: z.enum(["A", "B", "C", "D"]), explanation: z.string().trim().max(600) })).min(1).max(50))
        .describe("A student's practice paper only: questions you write yourself on the topic (put the topic in bank.chapter and the total in bank.count). The file takes questions already released to the student first, fills the rest with these and puts the answers on a separate page.") }),
    z.strictObject({ type: z.literal("exercise"), worked: z.boolean().optional().describe("A worked example: the answer and working are printed with the question"),
      separate_key: z.boolean().optional().describe("The answer key as its own file, when a separate key is asked for"),
      items: z.array(z.strictObject({ question: z.string().trim().min(5).max(700), options: unused(z.array(z.string().max(200)).max(6)),
        answer: z.string().trim().min(1).max(200).describe("The final answer only"), working: unused(z.string().trim().max(600)) })).min(1).max(50) })
      .describe("Practice questions or worked examples you write yourself, each with its answer. Use it for every made-up sum or quiz. Made-up names only, and never for the centre's records or figures."),
    z.strictObject({ type: z.literal("page_break") }),
    z.strictObject({ type: z.literal("speaker_notes"), text: z.string().trim().min(1).max(1500) }).describe("PowerPoint only: what the presenter says on the slide made by the blocks just before this one"),
  ])).min(1).max(200),
});
export type Spec = z.infer<typeof fileSpec>;
export const fileRequest = fileSpec.partial({ format: true, title: true, blocks: true }).extend({
  complete: z.boolean().optional().describe("True when these files finish the request. No further answer or tools needed."),
  title: unused(short), format: choice(formats.options), blocks: unused(fileSpec.shape.blocks),
  find_file: group(z.strictObject({ title: short, date: unused(z.string().refine(isRealDate)), from: unused(z.string().refine(isRealDate)), to: unused(z.string().refine(isRealDate)), refresh: z.boolean().optional() }))
    .describe("Find my original download by title keywords. Optional date or from/to in India. Set refresh to also remake it with current records."),
  preset: choice(["salary_sheet", "wall_ranks", "winner_certificates", "cash_day", "week_timetable", "monthly_register", "id_cards", "dues_by_batch", "balance_letters", "parents_meeting", "centre_report", "student_reports", "fee_statement", "homework_list", "previous_answer"])
    .describe("Ready-made reports. No title, format, blocks or prior query needed."),
  batch: unused(short), test: unused(short),
  date: unused(z.string().refine(isRealDate)).describe("Day in the requested week or month, YYYY-MM-DD. Defaults to today."),
  formats: unused(z.array(formats).min(1).max(5)).describe("All downloads requested for the same content"),
  edit: z.preprocess(v => v && typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length ? v :
    emptyGroup(v) ? undefined : v, z.strictObject({
    batch: unused(short).describe("Keep only this batch in a records table"),
    month: unused(z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)).describe("Reread the requested month, YYYY-MM"),
    target: unused(short).describe("Named file title, kind or ID from this chat. Omit for the last file."),
    undo: unused(z.boolean()).describe("Open the exact previous version of this download"),
    chart_first: unused(z.boolean()), exclude_students: unused(labelsList).describe("Omit these students from this table only. Never delete centre records."),
    add_columns: unused(labelsList), remove_columns: unused(labelsList), unpaid_only: z.boolean().optional(),
    sort_by: unused(short), descending: z.boolean().optional(),
  }).optional()).optional().describe("Revise the last download. Use {} to change format, layout or address. Supplied blocks are appended."),
});
type Input = Spec["blocks"][number];
export type Questions = Extract<Input, { type: "questions" }>;
export type Paper = { type: "paper"; title: string; minutes: number; marks: number; each?: number; sheetOnly?: boolean; sheet?: boolean; rough?: boolean; keyOnly?: boolean; solutions?: "separate" | "only"; penalty: string;
  warning?: string;
  /** A learner's own practice set. */
  practice?: boolean;
  origin?: { bank: number; written: number; review: number[]; repeated?: number; pattern?: string; released?: boolean };
  questions: { section: string; stem: string; options: string[]; hindi?: { stem: string; options: string[] }; answer?: string; solution?: string }[] };
export type Grid = { /** spreadsheet formulas by row and column, for a table the model composed */ formulas?: (string | undefined)[][]; type: "table" | "chart"; title: string; basis: string; columns: Column[]; rows: Cell[][]; kind?: z.infer<typeof kinds>; register?: boolean; ordered?: boolean; dayTotals?: boolean };
export type Stat = { label: string; value: Cell; unit: CellType };
export type Block = Exclude<Input, { ref: string } | { type: "stats" | "questions" | "centre_report" | "parents_meeting" | "my_progress" | "fields" | "signatures" | "blank_table" | "own_table" }> | Grid | { type: "stats"; items: Stat[] } | Paper;
export type DocumentSpec = { pageNumber?: number; pageCount?: number; biggerHeadings?: boolean; studentPages?: boolean; paperSize?: "A4" | "legal"; marginMm?: number; onePage?: boolean;
  logo?: string; address?: string; signature?: string; centre?: string; title: string; subtitle?: string; date: string; blocks: Block[]; landscape?: boolean; letters?: "full" | "half"; slideLimit?: number; print?: PrintLayout; fill?: () => Output; /** what a cut list leaves out */ cuts?: string[] };
export type Output = { bytes: Buffer; parts?: number };
const month = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
export function readableMonths(text: string) {
  return displayDates(text).replace(/\b\d{4}-(?:0[1-9]|1[0-2])\b(?!-\d)/g, s => month.format(new Date(s + "-01T00:00:00Z")));
}
export function chartKind(kind: Grid["kind"], labels: Cell[], column?: Column) {
  if (kind !== "line" || column?.type === "date" || /^(month|year|week|weekday|hour|quarter|time)$/i.test(column?.key ?? "")) return kind;
  return labels.every(v => /^(?:\d{4}(?:-\d\d(?:-\d\d)?)?|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*(?: \d{4})?|\d{1,2} [A-Z][a-z]{2} \d{4})$/.test(String(v))) ? kind : "bar";
}
export function cellValue(value: Cell, column: Column): Cell {
  if (typeof value !== "string" || column.type !== "text") return value;
  if (/^(start|end|time)$/.test(column.key) && /^\d\d?:\d\d$/.test(value)) {
    const [h, m] = value.split(":");
    return (Number(h) % 12 || 12) + ":" + m + (Number(h) < 12 ? " am" : " pm");
  }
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
  return r.columns.find(c => c.key === key) ?? r.columns.find(c => c.label.toLowerCase() === key.toLowerCase())
    ?? findColumn(r.columns, key);
}

function measure(r: WorkResult, { label, measure }: z.infer<typeof stat>): Stat {
  // Bind a named statistic to its own category before aggregating.
  const normalize = (s: string) => " " + s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
  const caption = normalize(label);
  let rows = r.rows;
  for (const c of r.columns.filter(c => c.type === "text" && !internalId(c))) {
    const groups = new Set(r.rows.map(row => row[c.key]).filter((v): v is string => typeof v === "string" && !!v.trim()));
    if (c.key === "mode" && r.source.args.dataset === "payments")
      for (const mode of paymentModeEnum.enumValues) groups.add(mode);
    const matches = [...groups].filter(value => caption.includes(normalize(value)));
    if (matches.length) rows = rows.filter(row => matches.includes(String(row[c.key])));
  }
  if (measure === "count") {
    // In a summary the lines are totals or groups, not the records: their number would be printed as if it counted people.
    const { measures, group_by: groups } = r.source.args;
    if (Array.isArray(measures) && measures.length) {
      const grouped = Array.isArray(groups) && groups.length > 0;
      const counts = r.columns.filter(c => numeric(c.type) && /^count(?:_|$)/.test(c.key));
      if (!grouped && counts.length === 1 && r.rows.length === 1) return { label, value: r.rows[0][counts[0].key], unit: counts[0].type };
      if (!grouped || counts.length) throw new UserError("This result is a summary, so count would count its lines. For " + label + " use " +
        [...grouped ? r.columns.filter(c => !numeric(c.type) && !internalId(c)).map(c => "count:" + c.key) : [], ...counts.map(c => "sum:" + c.key)].join(" or ") +
        (counts.length ? "." : "a result that counts the records."));
    }
    return { label, value: rows.length, unit: "number" };
  }
  if (measure.startsWith("count:")) {
    const c = column(r, measure.slice(6).trim());
    return { label, value: new Set(rows.map(row => row[c.key]).filter(v => v != null && v !== "")).size, unit: "number" };
  }
  const match = /^(sum|avg|min|max)(?::|\s+|\()(.+?)\)?$/.exec(measure);
  const c = column(r, match?.[2] ?? measure);
  if (!numeric(c.type)) throw new UserError("Choose a numeric column for " + label + ".");
  // Net amounts are signed. Grouped refunds need their own positive gross amount.
  if (r.source.args.dataset === "payments" && ["net", "sum_net"].includes(c.key) && match?.[1] === "sum" &&
      r.columns.some(col => col.key === "kind")) {
    const refund = /\brefunds?\b/.test(caption), receipt = /\b(receipts?|payments?)\b/.test(caption);
    if (refund !== receipt && !caption.includes(" net ")) {
      const kind = refund ? "refund" : "payment";
      const amount = rows.filter(row => row.kind === kind).map(row => Number(row[c.key]));
      return { label, value: Math.abs(sum(amount, c.type)), unit: c.type };
    }
  }
  const values = rows.map(row => row[c.key]).filter((n): n is number => typeof n === "number");
  const total = sum(values, c.type);
  const op = match?.[1] ?? "sum";
  if (values.length === 1) return { label, value: values[0], unit: c.type };
  if ((op === "avg" || op === "sum") && (c.type === "percent" || /(?:^|_)(avg|average|mean)(?:_|$)/i.test(c.key)))
    throw new UserError("Use the underlying counts for a combined rate. Group averages and percentages cannot be added or averaged.");
  const value = op === "sum" ? total : !values.length ? null : op === "avg" ? total / values.length
    : values.reduce((a, b) => op === "max" ? Math.max(a, b) : Math.min(a, b));
  return { label, unit: c.type, value };
}

/** The figure printed in a box over a one-line summary must be a figure of that line. */
function checked(r: WorkResult, box: Stat) {
  const { measures, group_by: groups } = r.source.args;
  if (!Array.isArray(measures) || !measures.length || Array.isArray(groups) && groups.length || r.rows.length !== 1) return box;
  const figures = r.columns.filter(c => numeric(c.type));
  if (box.value == null || figures.some(c => Number(r.rows[0][c.key]) === Number(box.value))) return box;
  throw new UserError(box.label + " would print " + box.value + ", which is not a figure in " + r.ref + ". Use " + figures.map(c => "sum:" + c.key).join(" or ") + ".");
}
export function grid(r: WorkResult, columns = r.columns, title = r.title, kind?: Grid["kind"]): Grid {
  if (kind && internalId(columns[0])) throw new UserError("Choose a name or date for the chart labels.");
  columns = columns.filter(c => !internalId(c));
  if (Array.isArray(r.source.args.measures) && r.source.args.measures.some(m => m.fn === "avg" &&
    (/(?:^|_)(avg|average|mean|percent|rate)(?:_|$)/i.test(m.column) || columns.some(c => c.key === "avg_" + m.column && c.type === "percent"))))
    throw new UserError("Use underlying counts instead of averaging group rates or averages.");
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
  if (r.source.tool === "person_report" && title === r.title) {
    title = String(r.source.args.table);
    r = { ...r, basis: "" };
  }
  if (r.source.args.table === "Weak and strong topics") {
    columns = columns.map(c => c.key === "percent" ? { ...c, label: "Net score" } : c);
    r = { ...r, basis: "Net score is marks earned after negative marking as a percentage of available marks." };
  }
  return { type: kind && rows.length >= 3 ? "chart" : "table", title: readableMonths(title), basis: readableMonths(r.basis), columns, rows,
    kind: kind && chartKind(kind, rows.map(r => r[0]), columns[0]) };
}

export async function resolveSpec(spec: Spec, results: WorkResults, now: Date, paper: (q: Questions) => Promise<Paper>,
  person?: (r: WorkResult) => Promise<Block[]>, phones?: Map<string, string>): Promise<DocumentSpec> {
  const get = (ref: string) => {
    const r = results.get(ref);
    if (!r) throw new UserError("Read the records again before using " + ref + ".");
    return r;
  };
  const blocks: Block[] = [], cut: string[] = [], cuts: string[] = [];
  let budget = 4 * 1024 * 1024;
  const add = (b: Block) => {
    if (b.type === "heading" || b.type === "paragraph") b = { ...b, text: displayDates(b.text) };
    if (b.type === "list") b = { ...b, items: b.items.map(displayDates) };
    budget -= Buffer.byteLength(JSON.stringify(b));
    if (budget < 0 || blocks.length >= 5000) throw new UserError("Split this report into smaller files.");
    blocks.push(b);
  };
  for (const b of spec.blocks) {
    switch (b.type) {
      case "my_progress": throw new UserError("Use my_progress alone on a learner or parent account.");
      case "centre_report": throw new UserError("Use centre_report on its own.");
      case "parents_meeting": throw new UserError("Choose PowerPoint for the parents' meeting.");
      case "attendance_register": case "daily_receipts": case "marksheet": case "fee_reminders": case "balance_reminders": case "dues_by_batch":
        if ((b.type === "fee_reminders" || b.type === "balance_reminders") && spec.blocks.length !== 1) throw new UserError("Make family letters in their own file.");
        for (const block of officeBlocks(b.type, get(b.ref), spec.format, phones, spec.half_page)) {
          if (block.type === "table") {
            block.title = readableMonths(block.title);
            block.rows = block.rows.map(row => row.map((v, i) => cellValue(v, block.columns[i])));
          }
          add(block);
        }
        break;
      case "fields": case "signatures":
        b.labels.forEach((label, i) => add({ type: "paragraph", text: label + "    " + (b.type === "fields" && b.values?.[i] || "___________________________________") }));
        break;
      case "blank_table":
        add({ type: "table", title: b.caption, basis: "Blank fields to fill in", columns: b.columns.map((label, i) => ({ label, key: String(i), type: "text" })),
          rows: Array.from({ length: b.rows }, () => b.columns.map(() => "")) });
        break;
      case "own_table": {
        if (b.rows.some(row => row.length > b.columns.length)) throw new UserError("A row of the table has more cells than it has headings.");
        const source = b.rows.map(row => b.columns.map((_, i) => row[i] ?? ""));
        const values = evaluate(source);
        add({ type: "table", title: b.caption ?? spec.title, basis: "", columns: b.columns.map((label, i) => ({ label, key: "own_" + i,
          type: values.some(row => typeof row[i] === "number") ? "number" as const : values.every(row => !row[i] || isRealDate(String(row[i]))) && values.some(row => row[i]) ? "date" as const : "text" as const })),
          rows: values.map(row => row.map(v => v === "" ? "-" : v)),
          formulas: source.map(row => row.map(v => typeof v === "string" && v.startsWith("=") ? v : undefined)) });
        if (b.chart) {
          const { kind, label, values: wanted } = b.chart;
          const heading = (name: string) => {
            const i = b.columns.findIndex(c => c.toLowerCase() === name.toLowerCase());
            if (i < 0) throw new UserError("The chart names “" + name + "”, which is not a heading of the table.");
            return i;
          };
          const drawn = [heading(label), ...wanted.map(heading)];
          // A line of totals (a sum or count running down other lines) is not one of the things compared, so it is not drawn.
          const total = (v: Cell) => /^=(?:ROUND\()?(?:SUM|SUMIF|COUNTIF|COUNT|AVERAGE|MIN|MAX)\(/i.test(String(v)) &&
            [...String(v).matchAll(/[A-Z]\$?(\d+):\$?[A-Z]\$?(\d+)/gi)].some(m => m[1] !== m[2]);
          const plotted = values.filter((row, r) => row[drawn[0]] !== "" && drawn.slice(1).every(i => typeof row[i] === "number" && !total(source[r][i])));
          if (!plotted.length) throw new UserError("The chart needs number columns.");
          add({ type: "chart", kind: kind ?? "bar", title: b.caption ?? spec.title, basis: "",
            columns: drawn.map((i, n) => ({ label: b.columns[i], key: "own_" + i, type: n ? "number" as const : "text" as const })),
            rows: plotted.map(row => drawn.map((i, n) => n ? row[i] : String(row[i]))) });
        }
        break;
      }
      case "table": {
        const r = get(b.ref);
        if (r.source.tool === "person_report" && r.source.args.table === "Next 14 days" && r.rows.length === 1 && r.columns.length === 1 && r.rows[0].schedule) {
          add({ type: "paragraph", text: String(r.rows[0].schedule) });
          break;
        }
        let rows = r.rows;
        if (b.exclude_students?.length) {
          const ids = b.exclude_students.map(value => {
            const v = value.toLowerCase();
            const exact = rows.filter(row => row.student_id === value || row.student?.toString().toLowerCase() === v);
            const matches = exact.length ? exact : rows.filter(row => row.student?.toString().toLowerCase().startsWith(v + " "));
            const found = new Set(matches.map(row => row.student_id));
            const [id] = found;
            if (found.size !== 1 || typeof id !== "string") throw new UserError("Choose one student by full name from this table.");
            return id;
          });
          b.exclude_students = ids;
          rows = rows.filter(row => !ids.includes(String(row.student_id)));
        }
        const limit = b.max_rank;
        if (limit) {
          const rank = column(r, "rank").key;
          rows = rows.filter(row => Number(row[rank]) > 0 && Number(row[rank]) <= limit);
        }
        if (b.unpaid_only) {
          const balance = column(r, "balance");
          rows = rows.filter(row => Number(row[balance.key]) > 0);
        }
        if (b.sort_by) {
          const key = column(r, b.sort_by === "amount" && !r.columns.some(c => c.key === "amount")
            ? r.columns.find(c => c.key === "balance" || c.key === "net")?.key ?? b.sort_by : b.sort_by).key;
          rows = [...rows].sort((a, z) => (b.descending ? -1 : 1) *
            (typeof a[key] === "number" && typeof z[key] === "number" ? Number(a[key]) - Number(z[key]) :
              String(a[key] ?? "").localeCompare(String(z[key] ?? ""), "en-IN", { numeric: true })));
        }
        // A list cut through equal figures says how many more have the figure on its last line.
        const by = b.sort_by ?? (r.source.args.sort as { column?: string } | undefined)?.column;
        const ranked = b.top && rows.length > b.top && by ? r.columns.find(c => c.key === by) ??
          (by === "amount" ? r.columns.find(c => c.key === "balance" || c.key === "net") : undefined) : undefined;
        if (ranked && numeric(ranked.type)) {
          const last = rows[b.top! - 1][ranked.key], same = (list: typeof rows) => list.filter(row => row[ranked.key] === last).length;
          const all = same(rows), shown = same(rows.slice(0, b.top));
          const figure = ranked.type === "rupees" ? formatINR(Math.round(Number(last) * 100)) : String(last) + (ranked.type === "percent" ? "%" : "");
          if (all > shown) cut.push(all + " rows have " + figure + ", the same as the last row here; this list shows " + shown + " of them.");
        }
        if (b.top) rows = rows.slice(0, b.top);
        const g = grid({ ...r, rows }, spec.example?.replace ? undefined : b.columns?.map(k => column(r, k)), b.caption);
        if (r.source.args.dataset === "teacher_work") {
          g.columns = g.columns.map(c => c.key === "sum_taken" ? { ...c, label: "Classes taken" } :
            c.key === "sum_covered" ? { ...c, label: "Classes covered" } : c);
          const taken = g.columns.findIndex(c => c.key === "taken" || c.key === "sum_taken");
          if (taken >= 0 && !g.rows.some(row => Number(row[taken]) > 0)) {
            g.columns[taken] = { key: "taken", label: "Classes taken", type: "text" };
            for (const row of g.rows) row[taken] = "Not recorded";
          }
        }
        if (b.register_month) {
          const student = column(r, "student");
          const [year, month] = b.register_month.split("-").map(Number);
          const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
          for (const start of [1, 17]) {
            if (start > 1) add({ type: "page_break" });
            const end = Math.min(start + 15, days);
            const dates = Array.from({ length: end - start + 1 }, (_, i) => ({
              key: "day_" + (start + i), type: "text" as const, label: String(start + i),
            }));
            add({ type: "table", register: true, basis: "", title: start + "–" + end + " " + readableMonths(b.register_month),
              columns: [student, ...dates], rows: rows.map(row => [row[student.key], ...dates.map(() => "")]) });
          }
          break;
        }
        if (b.blank_columns) {
          const blanks = b.blank_columns.map(s => s.replaceAll("_", " ").replace(/^./, c => c.toUpperCase()));
          if (g.columns.length + blanks.length > 32) throw new UserError("Choose at most 32 columns.");
          g.columns = [...g.columns, ...blanks.map((label, i) => ({ label, type: "text" as const, key: "blank_" + i }))];
          g.rows = g.rows.map(row => [...row, ...blanks.map(() => "")]);
          if (g.columns.length - blanks.length === 1 && blanks.length >= 7 && blanks.every(v => /^\d{1,2}(?: [a-z]+)?$/i.test(v))) {
            g.register = true;
            g.basis = "";
          } else g.basis = [g.basis, "Blank fields to fill in — " + blanks.join(", ")].filter(Boolean).join(". ");
        }
        add(g);
        for (const text of cut.splice(0)) { add({ type: "paragraph", text }); cuts.push(text); }
        break;
      }
      case "chart": {
        const r = get(b.ref);
        const columns = [b.label, ...b.values].map(k => column(r, k));
        let rows = r.rows;
        const series=columns.slice(1);
        const additive=series.every(c=>c.type!=="percent" && !/^(avg_|min_|max_|rank$|batch_average$|rating$|running_balance$)/.test(c.key));
        const weighted=r.lessonCounts && series.length===1 && ["percent","weighted_percent"].includes(series[0].key)
          ? new Map(rows.map((row,i)=>[row,r.lessonCounts![i]])) : undefined;
        const labels=rows.map(row=>row[columns[0].key]);
        const isoDates=columns[0].type==="date" || labels.every(v=>/^\d{4}-\d{2}(-\d{2})?$/.test(String(v)));
        const dated=isoDates || chartKind(b.kind,labels,columns[0])==="line";
        const limit=dated ? rows.length : categoryLimit(rows.length,b.top,additive || !!weighted,!!b.sort);
        const ordered = dated || !!(b.sort || rows.length>limit);
        if (isoDates) {
          const key=columns[0].key;
          rows=[...rows].sort((a,z)=>compare(a[key],z[key]));
        } else if (!dated && ordered) {
          const key = b.sort ? column(r, b.sort.column).key : columns[1].key;
          const direction = b.sort?.direction === "asc" ? 1 : -1;
          rows = [...rows].sort((a, z) => compare(a[key], z[key]) * direction);
        }
        let left = "";
        if (rows.length>limit) {
          const rest=rows.slice(limit);
          rows=rows.slice(0,limit);
          const others: Record<string, Cell> = { [columns[0].key]: "Others" };
          if(weighted){
            let classes=0,absent=0;
            for(const row of rest){
              const [n,a]=weighted.get(row)!;
              classes+=n;
              absent+=a;
            }
            if(!classes) throw new UserError("No counted lessons for the remaining batches.");
            others[series[0].key]=Math.round(1000*(classes-absent)/classes)/10;
            rows.push(others);
          }else if(b.top && additive && series.every(c=>sum(rest.map(row=>Number(row[c.key])||0),c.type)>5*Math.max(...rows.map(row=>Number(row[c.key])||0)))){
            // A "top ten" beside one huge "Others" bar would be ten flat lines.
            left="Top "+limit+" of "+(limit+rest.length)+". The other "+rest.length+" are not in the chart.";
          }else if(additive && series.every(c=>rest.every(row=>typeof row[c.key]==="number"))){
            for(const c of series) others[c.key]=sum(rest.map(row=>Number(row[c.key])),c.type);
            rows.push(others);
          }
        }
        const drawn = grid({ ...r, rows }, columns, r.title, b.kind);
        add({ ...drawn, ordered, basis: [left, drawn.basis].filter(Boolean).join(" ") });
        break;
      }
      case "stats": add({ type: "stats", items: b.items.map(s => checked(get(s.ref), measure(get(s.ref), s))) }); break;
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
        if (b.solutions === "only") b.key_only = true;
        if (b.solutions === "separate" && !b.with_answers && !b.key_only) throw new UserError("Choose with_answers to make a separate key and solutions.");
        if (b.omr_only && (spec.format !== "pdf" || b.key_only || b.with_answers)) throw new UserError("Use omr_only by itself for a PDF response sheet.");
        if (!["docx", "pdf"].includes(spec.format)) throw new UserError("Choose PDF or Word for a test paper.");
        if (spec.blocks.length !== 1) throw new UserError("Use one questions block per file. Make a separate answer key.");
        for (const set of new Set(b.sets ?? ["A"] as const)) {
          if (blocks.length) add({ type: "page_break" });
          const made = await paper(b.sets ? { ...b, sets: [set] } : b);
          add(made);
          // A learner gets one file, with the answers after the questions.
          if (made.practice) { add({ type: "page_break" }); add(await paper({ ...b, key_only: true })); }
        }
        break;
      case "heading":
        if (blocks.length || b.text !== spec.title) add(b);
        break;
      case "speaker_notes":
        if (spec.format !== "pptx") throw new UserError("Speaker notes belong to PowerPoint slides only.");
        add(b);
        break;
      default: add(b);
    }
  }
  // When the supplied first heading already names the deck, its short introduction belongs on the cover.
  const opening = spec.blocks[0];
  let subtitle = spec.subtitle;
  if (spec.format === "pptx" && opening.type === "heading" && opening.text === spec.title &&
      blocks[0]?.type === "paragraph" && blocks[0].text.length <= 150 && blocks[1]?.type === "heading") {
    subtitle = [...new Set([subtitle, blocks[0].text].filter(Boolean))].join("\n");
    blocks.shift();
  }
  const first = blocks[0];
  const letters = ["fee_reminders", "balance_reminders"].includes(spec.blocks[0].type) && first?.type === "heading";
  const print = !letters && ["pdf", "docx"].includes(spec.format) ? printLayout(spec, blocks, formatDate(todayIST(now))) : undefined;
  return { cuts, print, title: first?.type === "paper" ? (first.keyOnly ? first.solutions === "only" ? "Worked solutions" : first.solutions ? "Answer key" : "Answer key and solutions" : first.sheetOnly ? "OMR answer sheet" : "Question paper") : letters ? "Fee reminders" : readableMonths(spec.title),
    subtitle: first?.type === "paper" || letters || !subtitle ? undefined : displayDates(subtitle), date: formatDate(todayIST(now)), blocks,
    letters: letters ? spec.half_page ? "half" : "full" : undefined, landscape: spec.blocks.some(b => b.type === "attendance_register" || b.type === "table" && b.register_month) || spec.landscape };
}

export function lines(b: Extract<Block, { type: "heading" | "paragraph" | "list" }>) {
  // An item that brings its own number or bullet gets no second one.
  return b.type === "list" ? b.items.map(i => /^\s*(?:(?:Q\.?\s*)?\d{1,3}[.)]|[•\-–])\s/.test(i) ? i : "•  " + i) : [b.text];
}
export const labels = (g: Grid) => g.columns.map(c => c.label);
export const cells = (g: Grid, row: Cell[]) => row.map((v, i) => display(v, g.columns[i].type));
export const empty = "No matching records.";
