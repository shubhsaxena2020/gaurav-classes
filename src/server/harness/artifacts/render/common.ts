/** Pure helpers shared by renderers. No heavy imports: renderers themselves are loaded lazily (H-11). */
import type { Audience, Block, DocSpec } from "../docspec";

export const cellText = (v: string | number | boolean | null): string => (v === null ? "" : String(v));

export const OPTION_LABELS = "ABCDEFGH";

/** The blocks the audience may see: students never receive keys or solutions (they are removed here, not hidden). */
export function forAudience(spec: DocSpec, audience: Audience): DocSpec {
  if (audience === "teacher") return spec;
  return {
    ...spec,
    blocks: spec.blocks.map((b): Block => (b.type === "question" ? { ...b, key: undefined, solution: undefined } : b)),
  };
}

/** Question text lines in one fixed shape, used by the PDF and HTML renderers. */
export function questionLines(b: Extract<Block, { type: "question" }>, n: number, audience: Audience): string[] {
  const lines = [`Q${n}. ${b.text} [${b.marks} ${b.marks === 1 ? "mark" : "marks"}]`];
  b.options.forEach((o, i) => lines.push(`   (${OPTION_LABELS[i]}) ${o}`));
  if (audience === "teacher") {
    if (b.key !== undefined) lines.push(`   Answer: ${b.key}`);
    if (b.solution) lines.push(`   Solution: ${b.solution}`);
  }
  return lines;
}

export function chartRows(b: Extract<Block, { type: "chart" }>): { columns: string[]; rows: string[][] } {
  return {
    columns: ["", ...b.series.map((s) => s.name)],
    rows: b.labels.map((l, i) => [l, ...b.series.map((s) => (s.values[i] === undefined ? "" : String(s.values[i])))]),
  };
}
