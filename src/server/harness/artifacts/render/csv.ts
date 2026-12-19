/**
 * CSV renderer. Pure and light (no dependencies). EVERY field is quoted, and spreadsheet formula triggers are neutralised after
 * canonicalisation (H3-09): leading controls, whitespace, line breaks, zero-width and bidi characters are looked through when
 * detecting a trigger, and a trigger gets an apostrophe prefix. Only genuine finite numbers stay numeric.
 */
import type { Audience, DocSpec } from "../docspec";
import { cellText, chartRows, forAudience, OPTION_LABELS } from "./common";

/** Characters an importer may trim or ignore before deciding a cell is a formula. */
const IGNORABLE = /^[\u0000-\u0020\u007f-\u00a0\u00ad\u061c\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\ufeff]+/;
const TRIGGER = /^[=+\-@\t\r\n]/;

export function neutralise(s: string): string {
  const canon = s.normalize("NFKC").replace(IGNORABLE, "");
  const raw = s.replace(IGNORABLE, "");
  return TRIGGER.test(canon) || TRIGGER.test(raw) || TRIGGER.test(s) ? `'${s}` : s;
}

const q = (s: string): string => `"${s.replace(/"/g, '""')}"`;
const field = (v: string | number | boolean | null): string => (typeof v === "number" && Number.isFinite(v) ? String(v) : q(neutralise(cellText(v))));
const row = (cells: (string | number | boolean | null)[]): string => cells.map(field).join(",");

export function renderCsv(input: DocSpec, audience: Audience, marking: string): Buffer {
  const spec = forAudience(input, audience);
  const teacher = audience === "teacher";
  const out: string[] = [row([spec.title]), row([marking])];
  if (spec.confidentiality) out.push(row([spec.confidentiality]));
  let qn = 0;
  const optCols = OPTION_LABELS.split("").map((l) => `Option ${l}`);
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
      if (qn === 0) out.push("", row(["No", "Type", "Question", ...optCols, "Marks", ...(teacher ? ["Answer", "Solution"] : [])]));
      qn += 1;
      const opts = optCols.map((_, i) => b.options[i] ?? "");
      out.push(row([qn, b.kind, b.text, ...opts, b.marks, ...(teacher ? [b.key ?? "", b.solution ?? ""] : [])]));
    }
  }
  return Buffer.from("\ufeff" + out.join("\r\n") + "\r\n", "utf8");
}
