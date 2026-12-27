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
export function column(key: string, type: CellType = "text"): Column {
  const label = key === "count_distinct_student_id" ? "Students" : key.replaceAll("_", " ");
  return { key, type, label: label[0].toUpperCase() + label.slice(1) };
}

export function dataset(name: string, description: string, perm: Permission, types: Record<string, CellType>, load: Dataset["load"]): Dataset {
  return { name, description, perm, columns: Object.entries(types).map(([k, t]) => column(k, t)), load };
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
