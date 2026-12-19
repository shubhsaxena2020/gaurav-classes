/**
 * CSV renderer. Pure and light (no dependencies). Every cell is a string with spreadsheet formula triggers
 * neutralised AFTER canonicalisation (H-12): a cell that would start a formula is prefixed with an apostrophe.
 */
import type { Audience, DocSpec } from "../docspec";
import { cellText, chartRows, forAudience, OPTION_LABELS } from "./common";

/** `=`, `+`, `-`, `@`, tab, CR (and their full-width forms) can start a formula in Excel/Sheets/LibreOffice. */
export function neutralise(s: string): string {
  const canon = s.normalize("NFKC").replace(/^[ \u200b-\u200f\ufeff]+/, "");
  return /^[=+\-@\t\r]/.test(canon) || /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

const esc = (s: string): string => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
/** Numbers that are genuinely numeric stay unquoted; everything else goes through the neutraliser. */
const field = (v: string | number | boolean | null): string => (typeof v === "number" && Number.isFinite(v) ? String(v) : esc(neutralise(cellText(v))));
const row = (cells: (string | number | boolean | null)[]): string => cells.map(field).join(",");

export function renderCsv(input: DocSpec, audience: Audience = "student"): Buffer {
  const spec = forAudience(input, audience);
  const out: string[] = [row([spec.title])];
  if (spec.confidentiality) out.push(row([spec.confidentiality]));
  let q = 0;
  for (const b of spec.blocks) {
    if (b.type === "table") {
      out.push("");
      if (b.caption) out.push(row([b.caption]));
      out.push(row(b.columns));
      for (const r of b.rows) out.push(row(r));
    } else if (b.type === "chart") {
      const c = chartRows(b);
      out.push("", row([b.title]), row(c.columns), ...c.rows.map((r) => row(r)));
    } else if (b.type === "question") {
      if (q === 0) out.push("", row(["No", "Type", "Question", ...Array.from(OPTION_LABELS).slice(0, 4).map((l) => `Option ${l}`), "Marks", ...(audience === "teacher" ? ["Answer"] : [])]));
      q += 1;
      const opts = [0, 1, 2, 3].map((i) => b.options[i] ?? "");
      out.push(row([q, b.kind, b.text, ...opts, b.marks, ...(audience === "teacher" ? [b.key ?? ""] : [])]));
    }
  }
  return Buffer.from("\ufeff" + out.join("\r\n") + "\r\n", "utf8");
}
