import type { CardSource } from "./events";

/**
 * Shared working memory of the agent. Every read tool stores its rows here and hands the model a short reference (R1, R2, …) with the exact totals.
 * Charts, reports and files are built from a reference, so a number on screen or in a file always comes from the records and is never retyped by the model.
 */
export type CellType = "text" | "number" | "rupees" | "percent" | "date";
export type Cell = string | number | null;
/** Rupee cells are in rupees (not paise), percent cells are 0-100, dates are YYYY-MM-DD. */
export type Column = { key: string; label: string; type: CellType };
export const internalId = (c: Column) => c.type === "text" && /(^|_)id$/i.test(c.key);
export type WorkResult = {
  ref: string;
  title: string;
  columns: Column[];
  /** Every matching row, never a page of them. */
  rows: Record<string, Cell>[];
  /** Server only. Rebuilt from authorised rows when a later preview uses this list. */
  studentIds?: string[];
  lessonCounts?: [classes: number, absent: number][];
  /** What was asked in plain words: the period, the filters, the batch. Printed under charts and in files. */
  basis: string;
  asOf: string;
  /** How to read the same thing again, with the permissions of whoever asks then. */
  source: CardSource;
};

export class WorkResults {
  private readonly items = new Map<string, WorkResult>();
  constructor(private seq = 0) {}
  add(result: Omit<WorkResult, "ref">): WorkResult {
    const item = { ...result, ref: `R${++this.seq}` };
    this.items.set(item.ref, item);
    return item;
  }
  /** Puts back a result of an earlier message under its old reference. */
  restore(item: WorkResult) {
    this.items.set(item.ref, item);
    this.seq = Math.max(this.seq, Number(item.ref.slice(1)) || 0);
  }
  get(ref: string): WorkResult | undefined {
    return this.items.get(ref.trim().toUpperCase());
  }
  all(): WorkResult[] {
    return [...this.items.values()];
  }
}
