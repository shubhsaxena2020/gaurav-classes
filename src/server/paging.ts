import { ilike, or, sql, type SQL } from "drizzle-orm";
import { students } from "@/db/schema";
import { noNul } from "@/lib/utils";

/**
 * Shared helpers for every list screen (students, enrolments, payments, dues, batches).
 * Lists are paged with a keyset cursor: the page asks for the rows after the last row it showed, in a fixed total
 * order (a sort value plus the row id as tie-breaker). Unlike OFFSET it costs the same on page 1 and page 400, and
 * no row is skipped or repeated when rows are added meanwhile. One page is at most MAX_PAGE rows.
 */
export const PAGE_SIZE = 30;
export const MAX_PAGE = 50;
/** The CSV export reads whole lists in fewer, larger chunks than a screen shows (the screens still page by 20 to 30). */
export const MAX_EXPORT_PAGE = 250;

export type CursorValue = string | number;
export type Page<T> = { rows: T[]; /** Opaque cursor for the next page, null on the last page. */ next: string | null; size: number };

export function pageSize(n?: number): number {
  if (!n || !Number.isFinite(n)) return PAGE_SIZE;
  return Math.max(1, Math.min(MAX_PAGE, Math.floor(n)));
}

export const encodeCursor = (values: CursorValue[]): string => Buffer.from(JSON.stringify(values), "utf8").toString("base64url");

/** The values behind a cursor, or null when it is missing or not a cursor this app made (a tampered one just shows page 1). */
export function decodeCursor(raw: string | null | undefined, arity: number): CursorValue[] | null {
  if (!raw || raw.length > 400) return null;
  try {
    const v: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (!Array.isArray(v) || v.length !== arity) return null;
    if (!v.every((x) => (typeof x === "string" && !x.includes("\0")) || (typeof x === "number" && Number.isFinite(x)))) return null;
    return v as CursorValue[];
  } catch {
    return null;
  }
}

/**
 * `rows` must have been read with limit `size + 1`: the extra row only proves another page exists and is never shown.
 */
export function finishPage<T>(rows: T[], size: number, keyOf: (row: T) => CursorValue[]): Page<T> {
  const more = rows.length > size;
  const shown = more ? rows.slice(0, size) : rows;
  return { rows: shown, next: more && shown.length ? encodeCursor(keyOf(shown[shown.length - 1])) : null, size };
}

/** SQL for "after this cursor" in an all-ascending or all-descending order: (a, b, c) > (x, y, z). */
export function afterCursor(cols: SQL[], cursor: CursorValue[] | null, dir: "asc" | "desc" = "asc", casts: string[] = []): SQL | undefined {
  if (!cursor) return undefined;
  const left = sql.join(cols, sql`, `);
  const right = sql.join(cursor.map((v, i) => (casts[i] ? sql`${v}::${sql.raw(casts[i])}` : sql`${v}`)), sql`, `);
  return dir === "asc" ? sql`(${left}) > (${right})` : sql`(${left}) < (${right})`;
}

/** LIKE pattern for a typed search: user text is escaped so %, _ and \ match themselves. */
export const likePattern = (v: string) => `%${v.replace(/[%_\\]/g, "\\$&")}%`;

/** Trimmed, NUL-free search text and its digits (a phone search starts at 3 digits). */
export function searchText(q: string | undefined | null): { q: string | undefined; digits: string } {
  const t = q ? noNul(q).trim().slice(0, 80) : "";
  return { q: t || undefined, digits: t.replace(/\D/g, "") };
}

/** Name or phone search on students (a phone search starts at 3 digits). Served by the trigram indexes, so it never scans the table. */
export function studentSearchCond(rawQ: string | undefined | null): SQL | undefined {
  const { q, digits } = searchText(rawQ);
  if (!q) return undefined;
  return digits.length >= 3
    ? or(ilike(students.name, likePattern(q)), ilike(students.phone, likePattern(digits)), ilike(students.guardianPhone, likePattern(digits)))
    : ilike(students.name, likePattern(q));
}
