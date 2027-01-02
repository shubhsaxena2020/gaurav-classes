import type { Permission } from "@/lib/permissions";
import { formatINR } from "@/lib/money";
import type { ToolCtx } from "../tools";
import type { Cell, CellType, Column } from "../work";
import type { Page } from "../../../paging";

export type Row = Record<string, Cell>;
export type Range = { summary?: boolean; from?: string; to?: string; studentIds?: string[]; batchIds?: string[]; teacherId?: string };
export type Dataset = {
  name: string; description: string; perm: Permission; columns: Column[];
  load(ctx: ToolCtx, range: Range): Promise<Row[]>;
};
const captions: Record<string,string> = {
  net:"Fees collected", received:"Payments received", refunded:"Refunds", paid:"Paid after refunds",
  total:"Total fees", balance:"Unpaid balance", next_due:"Next due date", mode:"Payment mode",
  gst:"GST", mrp:"MRP", whatsapp:"WhatsApp", score:"Marks", maximum:"Maximum marks", batch_average:"Batch average",
  taken:"Classes taken", assigned_at_ist:"Assigned at (India)", counted:"Counted", percent:"Percentage",
  weighted_percent:"Attendance", enrolled:"Students enrolled", count:"Records", class:"School class",
  ai_calls:"AI requests", ai_settings:"AI settings", accepting:"Submissions", receipts_today:"Receipts today",
  still_to_mark:"Classes still to mark", registers:"Attendance registers", shop_sales:"Shop sales", duration_minutes:"Duration in minutes",
  fee_plans:"Fee plans", teacher_work:"Teacher activity", identity:"Student and batches", unseen:"Unread notices",
  kind:"Type", basis:"Based on", cover:"Substitute", phone_status:"Phone on file", due_date:"Due date",
};
const nouns: Record<string,string> = {
  student:"Students",teacher:"Teachers",batch:"Batches",test:"Tests",enrolment:"Enrolments",branch:"Branches",
  receipt:"Receipts",date:"Days",course:"Courses",subject:"Subjects",staff:"Staff members",parent:"Parents",
};
export function column(key: string, type: CellType = "text"): Column {
  const parts = /^(count_distinct|count|sum|avg|min|max|weighted)_(.+)$/.exec(key);
  const field = parts?.[2] ?? key;
  const plain = field.replace(/_id$/, "").replaceAll("_"," ");
  let label = captions[key] ?? captions[field] ?? plain[0].toUpperCase()+plain.slice(1);
  if (parts && !captions[key]) {
    const name=label[0].toLowerCase()+label.slice(1);
    switch(parts[1]) {
      case "count_distinct": label=nouns[plain] ?? "Different values for "+name; break;
      case "count": label="Records with "+name; break;
      case "avg": label="Average "+name; break;
      case "min": label=(field==="date"?"Earliest ":"Lowest ")+name; break;
      case "max": label=(field==="date"?"Latest ":"Highest ")+name; break;
      case "sum": if(!["net","received","total","refunded","taken","enrolled"].includes(field)) label="Total "+name; break;
    }
  }
  return {key,type,label};
}

// Keep a named top group intact. Only automatic grouping reserves a slot for the remainder.
export function categoryLimit(count: number, top?: number, combine=true, sorted=false) {
  // The model sometimes fills in 1 without a ranking. Keep a small comparison intact.
  if (count<=12 && top===1 && !sorted) return count;
  if (top) return Math.min(count,top,15);
  return count<=12 ? count : combine ? 11 : 12;
}

export function dataset(name: string, description: string, perm: Permission, types: Record<string, CellType>, load: Dataset["load"]): Dataset {
  return { name, description, perm, columns: Object.entries(types).map(([k, t]) => {
    const c=column(k,t);
    if (k==="percent" && name.includes("attendance")) c.label="Attendance";
    if (k==="total" && !["fees","fee_plans"].includes(name)) c.label="Total";
    if (k==="enrolled" && name==="students") c.label="Active batches";
    return c;
  }), load };
}

export async function pages<T>(read: (cursor?: string) => Promise<Page<T>>) {
  const rows: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    rows.push(...page.rows);
    cursor = page.next ?? undefined;
  } while (cursor);
  return rows;
}

export const status = (active: boolean) => active ? "active" : "inactive";
export function display(value: Cell, type: CellType) {
  if (value == null || value === "") return "not recorded";
  if (type === "rupees") return formatINR(Math.round(Number(value) * 100));
  return type === "percent" ? Math.round(Number(value) * 10) / 10 + "%" : String(value);
}
export function sum(values: number[], type: CellType) {
  return type === "rupees" ? values.reduce((a, b) => a + Math.round(b * 100), 0) / 100 : values.reduce((a, b) => a + b, 0);
}
