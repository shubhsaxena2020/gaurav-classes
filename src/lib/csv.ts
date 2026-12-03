/** CSV text for downloads. Cells that a spreadsheet could read as a formula are defused with a leading apostrophe. */
export function csvCell(v: string | number | null | undefined): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: (string | number | null | undefined)[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/** Rupees with two decimals for a CSV column (spreadsheets sum these). */
export const rupeesCsv = (paise: number) => (paise / 100).toFixed(2);

/** Data rows only (no header), each ending in CRLF: what a streamed export writes for one chunk. */
export const csvRows = (rows: (string | number | null | undefined)[][]): string => rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + (rows.length ? "\r\n" : "");
