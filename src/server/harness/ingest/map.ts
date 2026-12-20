/**
 * Column-mapping assistant for CSV/Excel uploads (WP-12). Deterministic: exact key/label/alias, then close spellings and token overlap, then
 * (for the student mobile column only) what the cells look like. It never guesses between two equally good headers (it leaves the column
 * unmapped as "ambiguous"), never uses a header twice, and marks every non-exact match as needing a person's confirmation. The proposal is only a
 * suggestion: staging takes the person's explicit mapping, never the proposal. Pure given its inputs.
 */
import { parseCsv, parsePhoneCell, type ParsedCsv } from "@/lib/csv-parse";
import { toCsv } from "@/lib/csv";
import { INGEST_LIMITS } from "./limits";
import { KINDS, type Col, type ImportKind } from "@/server/import-kinds";

export type MapHow = "exact" | "fuzzy" | "values" | "ambiguous" | "none";
export type MappedColumn = { key: string; label: string; required: boolean; index: number | null; how: MapHow; score: number };
export type MappingProposal = { kind: ImportKind; columns: MappedColumn[]; /** Header positions nothing maps to (ignored by the import). */ unmapped: number[]; complete: boolean; /** Keys a person must confirm: anything not an exact match. */ needsConfirmation: string[] };
/** key -> header position (0-based) or null. This is what a person confirms and what staging takes. */
export type Mapping = Record<string, number | null>;

export const normHeader = (h: string): string =>
  h
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/\((?:optional|required|mandatory)\)|\b(?:optional|required|mandatory)\b|[*#]/g, " ")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

const tokens = (n: string) => n.split("_").filter(Boolean);
const tokenEq = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 2 && (a.startsWith(b) || b.startsWith(a)) && Math.abs(a.length - b.length) <= 4);
function jaccard(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const inter = a.filter((x) => b.some((y) => tokenEq(x, y))).length;
  return inter / (a.length + b.length - inter);
}
function lev(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = t;
    }
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length, 1);
}
const names = (c: Col): string[] => [c.key, normHeader(c.label), ...(c.aliases ?? []).map(normHeader)];

type Cand = { key: string; idx: number; score: number; how: Exclude<MapHow, "ambiguous" | "none"> };
function score(h: string, c: Col): { score: number; how: "exact" | "fuzzy" } | null {
  const n = normHeader(h);
  if (!n) return null;
  const ns = names(c);
  if (ns.includes(n)) return { score: 1, how: "exact" };
  let best = 0;
  for (const cn of ns) {
    const l = lev(n, cn);
    if (l >= 0.8) best = Math.max(best, l * 0.9);
    const j = jaccard(tokens(n), tokens(cn));
    if (j >= 0.66) best = Math.max(best, 0.72 + (j - 0.66) * 0.1);
  }
  return best >= 0.72 ? { score: best, how: "fuzzy" } : null;
}

export function proposeMapping(kind: ImportKind, header: string[], sample: string[][]): MappingProposal {
  const cols = KINDS[kind].columns;
  const cands: Cand[] = [];
  header.forEach((h, idx) => {
    for (const c of cols) {
      const s = score(h, c);
      if (s) cands.push({ key: c.key, idx, ...s });
    }
  });
  // values-based help for the student mobile column only: a header nothing else claims, whose cells are overwhelmingly valid mobile numbers
  if (kind === "students" && !cands.some((c) => c.key === "phone")) {
    header.forEach((_h, idx) => {
      if (cands.some((c) => c.idx === idx && c.score >= 0.72)) return;
      const cells = sample.map((r) => (r[idx] ?? "").trim()).filter(Boolean).slice(0, 200);
      if (cells.length >= 3 && cells.filter((v) => parsePhoneCell(v)?.ok).length / cells.length >= 0.8) cands.push({ key: "phone", idx, score: 0.6, how: "values" });
    });
  }
  const ambiguous = new Set<string>();
  for (const c of cols) {
    const mine = cands.filter((x) => x.key === c.key).sort((a, b) => b.score - a.score);
    if (mine.length > 1 && Math.abs(mine[0].score - mine[1].score) < 1e-9) ambiguous.add(c.key);
  }
  const taken = new Set<number>();
  const out = new Map<string, MappedColumn>();
  for (const x of cands.filter((c) => !ambiguous.has(c.key)).sort((a, b) => b.score - a.score || a.idx - b.idx)) {
    if (out.has(x.key) || taken.has(x.idx)) continue;
    const col = cols.find((c) => c.key === x.key)!;
    out.set(x.key, { key: x.key, label: col.label, required: !!col.required, index: x.idx, how: x.how, score: Math.round(x.score * 100) / 100 });
    taken.add(x.idx);
  }
  const columns = cols.map((c): MappedColumn => out.get(c.key) ?? { key: c.key, label: c.label, required: !!c.required, index: null, how: ambiguous.has(c.key) ? "ambiguous" : "none", score: 0 });
  return {
    kind,
    columns,
    unmapped: header.map((_h, i) => i).filter((i) => !taken.has(i)),
    complete: columns.every((c) => !c.required || c.index !== null),
    needsConfirmation: columns.filter((c) => c.index !== null && c.how !== "exact").map((c) => c.key),
  };
}

export const toMapping = (p: MappingProposal): Mapping => Object.fromEntries(p.columns.map((c) => [c.key, c.index]));

/** A person's mapping must be complete for the required columns, inside the header, and never reuse a header. Returns a plain-English problem or null. */
export function mappingProblem(kind: ImportKind, mapping: Mapping, width: number): string | null {
  const cols = KINDS[kind].columns;
  const used = new Set<number>();
  for (const [k, v] of Object.entries(mapping)) {
    if (!cols.some((c) => c.key === k)) return `"${k.slice(0, 40)}" is not a column this import uses.`;
    if (v === null) continue;
    if (!Number.isInteger(v) || v < 0 || v >= width) return "A chosen column is not in the file.";
    if (used.has(v)) return "One column of the file cannot fill two fields.";
    used.add(v);
  }
  const missing = cols.filter((c) => c.required && (mapping[c.key] ?? null) === null).map((c) => c.label);
  return missing.length ? `Choose a column for: ${missing.join(", ")}.` : null;
}

export type Canonical = { csv: string; /** canonical line -> source line, so errors point at the person's own file. */ lineMap: Map<number, number>; rows: number } | { problem: string };

/** The file re-written with the import's own column keys, so the existing parser, checks and dry run apply unchanged. */
export function canonicalCsv(kind: ImportKind, parsed: ParsedCsv, mapping: Mapping): Canonical {
  const cols = KINDS[kind].columns;
  const bad = mappingProblem(kind, mapping, parsed.header.length);
  if (bad) return { problem: bad };
  if (!parsed.rows.length) return { problem: "The file has a header but no rows." };
  if (parsed.rows.length > Math.min(KINDS[kind].maxRows, INGEST_LIMITS.table.maxRows)) return { problem: `The file has ${parsed.rows.length.toLocaleString("en-IN")} rows. The limit for this import is ${Math.min(KINDS[kind].maxRows, INGEST_LIMITS.table.maxRows).toLocaleString("en-IN")}; split it.` };
  const width = parsed.header.length;
  const lineMap = new Map<number, number>();
  const body: string[][] = [];
  for (const r of parsed.rows) {
    if (r.cells.slice(width).some((x) => x.trim())) return { problem: `Row ${r.line} has more values than the header has columns. Fix the row (a comma inside a value needs quotes) and upload again.` };
    lineMap.set(body.length + 2, r.line);
    body.push(cols.map((c) => { const i = mapping[c.key]; return i === null || i === undefined ? "" : (r.cells[i] ?? "").replace(/\s*[\r\n]+\s*/g, " "); }));
  }
  return { csv: toCsv(cols.map((c) => c.key), body), lineMap, rows: body.length };
}

export { parseCsv };
