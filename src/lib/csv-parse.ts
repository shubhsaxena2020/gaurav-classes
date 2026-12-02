import { isRealDate } from "./money";
import { normalizePhone } from "./phone";

/** A problem with the file as a whole (not one row). The message is written for the person who uploaded it. */
export class CsvError extends Error {}

export type CsvRow = {
  /** Spreadsheet row number: the header is row 1, a blank row still counts. */
  line: number;
  cells: string[];
};
export type ParsedCsv = { header: string[]; rows: CsvRow[]; delimiter: string };

/**
 * Bytes to text. UTF-8 (with or without a BOM) is the normal case; an Excel "CSV (Comma delimited)" file saved on Windows is Windows-1252, and
 * Excel's "Unicode Text" is UTF-16 with a BOM. The note says when the file was not UTF-8, so the report can warn about characters that did not survive.
 */
export function decodeFile(bytes: Uint8Array): { text: string; note: string } {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), note: "" };
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder("utf-16be").decode(bytes.subarray(2)), note: "" };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), note: "" };
  } catch {
    return {
      text: new TextDecoder("windows-1252").decode(bytes),
      note: 'The file is not UTF-8, so it was read as Windows-1252. Names in other scripts (for example Hindi) may not have survived the export; save as "CSV UTF-8" to be safe.',
    };
  }
}

const blank = (cells: string[]) => cells.every((c) => c.trim() === "");

function detectDelimiter(text: string): string {
  // Count the candidates on the first line, outside quotes.
  let inQ = false;
  const n: Record<string, number> = { ",": 0, ";": 0, "\t": 0 };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') inQ = !inQ;
    else if (!inQ && (c === "\n" || c === "\r")) {
      if (n[","] + n[";"] + n["\t"] > 0) break;
    } else if (!inQ && c in n) n[c]++;
  }
  return n[";"] > n[","] && n[";"] >= n["\t"] ? ";" : n["\t"] > n[","] ? "\t" : ",";
}

/** RFC 4180 reader that also copes with a BOM, CR / LF / CRLF, a different delimiter, quoted newlines and trailing blank rows. */
export function parseCsv(input: string): ParsedCsv {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const delimiter = detectDelimiter(text);
  const records: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQ = false;
  let quoteRow = 0;
  const endCell = () => {
    row.push(cell);
    cell = "";
  };
  const endRow = () => {
    endCell();
    records.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQ = false;
      } else cell += c;
    } else if (c === '"' && cell === "") {
      inQ = true;
      quoteRow = records.length + 1;
    } else if (c === delimiter) endCell();
    else if (c === "\n") endRow();
    else if (c === "\r") {
      if (text[i + 1] === "\n") i++;
      endRow();
    } else cell += c;
  }
  if (inQ) throw new CsvError(`A quote that was opened in row ${quoteRow} is never closed. Check that row for a stray " character.`);
  if (cell !== "" || row.length) endRow();
  // The first non-blank record is the header; row numbers count every record, blank or not.
  const first = records.findIndex((r) => !blank(r));
  if (first < 0) throw new CsvError("The file is empty.");
  const header = records[first].map((h) => h.trim());
  const rows: CsvRow[] = [];
  records.forEach((cells, idx) => {
    if (idx <= first || blank(cells)) return;
    rows.push({ line: idx + 1, cells });
  });
  return { header, rows, delimiter };
}

export type Cell<T> = { ok: true; value: T } | { ok: false; error: string };

export function parsePhoneCell(raw: string): Cell<string> {
  const s = raw.trim();
  if (/^\d(\.\d+)?e\+?\d+$/i.test(s)) return { ok: false, error: "Excel turned this number into scientific notation (for example 9.87654E+09). Format the phone column as Text, then type the numbers again." };
  const p = normalizePhone(s);
  return p ? { ok: true, value: p } : { ok: false, error: "Not a valid 10-digit mobile number (+91, spaces and a leading 0 are fine)." };
}

/** DD/MM/YYYY (also - or .) and YYYY-MM-DD. Two-digit years are refused: they are ambiguous. Blank is allowed (the caller decides if it is required). */
export function parseDateCell(raw: string): Cell<string> {
  const s = raw.trim();
  if (!s) return { ok: true, value: "" };
  let iso = "";
  let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) iso = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  else if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s))) iso = s;
  if (iso && isRealDate(iso)) return { ok: true, value: iso };
  return { ok: false, error: "Use a real date written DD/MM/YYYY, for example 05/01/2026." };
}

/** "07:30", "7:30", "07:30:00" or "7:30 PM" to 24-hour "HH:MM". */
export function parseTimeCell(raw: string): Cell<string> {
  const m = /^(\d{1,2}):([0-5]\d)(?::[0-5]\d)?\s*([ap]m)?$/i.exec(raw.trim());
  if (m) {
    let h = Number(m[1]);
    const ap = m[3]?.toLowerCase();
    if (ap) {
      if (h < 1 || h > 12) return { ok: false, error: "Enter a time like 07:30 or 7:30 PM." };
      h = (h % 12) + (ap === "pm" ? 12 : 0);
    }
    if (h <= 23) return { ok: true, value: `${String(h).padStart(2, "0")}:${m[2]}` };
  }
  return { ok: false, error: "Enter a time like 07:30 or 7:30 PM." };
}

const DAY_NAMES = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
/** 1 = Monday ... 7 = Sunday, from "Mon", "monday" or "1".."7". */
export function parseWeekday(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  if (/^[1-7]$/.test(s)) return Number(s);
  if (s.length < 3) return null;
  const i = DAY_NAMES.findIndex((d) => d.startsWith(s));
  return i >= 0 ? i + 1 : null;
}
