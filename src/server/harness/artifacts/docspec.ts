/**
 * DocSpec: a typed, validated block document (plan A.5). Produced by the model or by code, never free layout.
 * Pure (zod only). `checkDocSpecSize` runs on the RAW input before parsing or rendering (H-12).
 */
import { z } from "zod";
import { LIMITS } from "./limits";

// No control characters except tab/newline; bounded everywhere.
const Text = z.string().max(LIMITS.textChars).refine((s) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s), "control characters are not allowed");
const Short = Text.pipe(z.string().max(300));
const Marks = z.number().min(0).max(1000);

export const BlockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("heading"), level: z.union([z.literal(1), z.literal(2), z.literal(3)]), text: Short }),
  z.object({ type: z.literal("paragraph"), text: Text }),
  z.object({ type: z.literal("list"), ordered: z.boolean().default(false), items: z.array(Short).min(1).max(LIMITS.listItems) }),
  z.object({
    type: z.literal("table"),
    caption: Short.optional(),
    columns: z.array(Short).min(1).max(LIMITS.tableColumns),
    rows: z.array(z.array(z.union([Short, z.number(), z.boolean(), z.null()])).max(LIMITS.tableColumns)).max(LIMITS.tableRows),
  }),
  z.object({
    type: z.literal("question"),
    kind: z.enum(["mcq", "numeric", "short"]),
    text: Text,
    options: z.array(Short).max(LIMITS.options).default([]),
    /** Teacher-only. Never rendered for the student audience. */
    key: Short.optional(),
    solution: Text.optional(),
    marks: Marks.default(1),
  }),
  z.object({ type: z.literal("math"), latex: Short }),
  /** Only an artifact id (never a URL or path). Release 1 renders the alt text. */
  z.object({ type: z.literal("image"), artifactId: z.string().regex(/^art_[0-9a-f-]{36}$/), alt: Short }),
  /** Restricted internal ChartSpec (no Vega, H-11/H-12). Release 1 renders it as a data table. */
  z.object({
    type: z.literal("chart"),
    kind: z.enum(["bar", "line"]),
    title: Short,
    labels: z.array(Short).min(1).max(60),
    series: z.array(z.object({ name: Short, values: z.array(z.number().finite()).max(60) })).min(1).max(6),
  }),
  z.object({ type: z.literal("page_break") }),
]);
export type Block = z.infer<typeof BlockSchema>;

export const DocSpecSchema = z.object({
  v: z.literal(1),
  title: Short,
  subtitle: Short.optional(),
  header: Short.optional(),
  footer: Short.optional(),
  watermark: z.string().max(40).optional(),
  /** Provenance / confidentiality line printed on every export (H-12). */
  confidentiality: Short.optional(),
  blocks: z.array(BlockSchema).min(1).max(LIMITS.blocks),
});
export type DocSpec = z.infer<typeof DocSpecSchema>;
export type Audience = "student" | "teacher";

export class DocSpecTooLarge extends Error {
  constructor(readonly reason: string) {
    super(`DocSpec rejected: ${reason}`);
  }
}

/**
 * Cheap checks on untrusted input BEFORE zod parsing and long before rendering: raw byte size, and counts on the
 * already-parsed value. Throws DocSpecTooLarge. Parsing happens on a string of bounded length only.
 */
export function checkDocSpecSize(raw: unknown): void {
  let value: unknown = raw;
  if (typeof raw === "string") {
    if (Buffer.byteLength(raw, "utf8") > LIMITS.docSpecBytes) throw new DocSpecTooLarge(`larger than ${LIMITS.docSpecBytes} bytes`);
    try {
      value = JSON.parse(raw);
    } catch {
      throw new DocSpecTooLarge("not valid JSON");
    }
  } else {
    // Objects are measured with a bounded walk: the node budget is charged BEFORE a child is queued, so a wide array stops early.
    // JSON punctuation and quoting are counted too (a string costs its bytes + 2, each array element / key +1).
    let budget = LIMITS.docSpecBytes;
    const MAX_NODES = 50_000;
    let nodes = 0;
    const charge = (n: number) => {
      budget -= n;
      if (budget < 0) throw new DocSpecTooLarge(`larger than ${LIMITS.docSpecBytes} bytes`);
    };
    const stack: unknown[] = [raw];
    while (stack.length) {
      const v = stack.pop();
      if (typeof v === "string") charge(Buffer.byteLength(JSON.stringify(v), "utf8") + 1);
      else if (typeof v === "number" || typeof v === "boolean" || v === null) charge(String(v).length + 1);
      else if (Array.isArray(v)) {
        charge(2);
        for (const x of v) {
          if (++nodes > MAX_NODES) throw new DocSpecTooLarge("too many nodes");
          charge(1);
          stack.push(x);
        }
      } else if (v && typeof v === "object") {
        for (const k in v) {
          if (!Object.hasOwn(v, k)) continue;
          if (++nodes > MAX_NODES) throw new DocSpecTooLarge("too many nodes");
          charge(Buffer.byteLength(JSON.stringify(k), "utf8") + 2);
          stack.push((v as Record<string, unknown>)[k]);
        }
      }
    }
  }
  const blocks = (value as { blocks?: unknown } | null)?.blocks;
  if (!Array.isArray(blocks)) return; // zod will reject the shape; nothing expensive can happen yet
  if (blocks.length > LIMITS.blocks) throw new DocSpecTooLarge(`more than ${LIMITS.blocks} blocks`);
  let cells = 0;
  let questions = 0;
  let chars = 0;
  for (const b of blocks as Record<string, unknown>[]) {
    if (!b || typeof b !== "object") continue;
    if (b.type === "table" && Array.isArray(b.rows)) {
      if (b.rows.length > LIMITS.tableRows) throw new DocSpecTooLarge(`table with more than ${LIMITS.tableRows} rows`);
      for (const r of b.rows) cells += Array.isArray(r) ? r.length : 0;
      if (cells > LIMITS.tableCells) throw new DocSpecTooLarge(`more than ${LIMITS.tableCells} table cells`);
    }
    if (b.type === "question" && ++questions > LIMITS.questions) throw new DocSpecTooLarge(`more than ${LIMITS.questions} questions`);
    if (typeof b.text === "string") chars += b.text.length;
  }
  if (chars > LIMITS.totalChars) throw new DocSpecTooLarge(`more than ${LIMITS.totalChars} characters of text`);
}

/** Size-check, then validate. Returns the typed spec or throws DocSpecTooLarge / ZodError. */
export function parseDocSpec(raw: unknown): DocSpec {
  checkDocSpecSize(raw);
  return DocSpecSchema.parse(typeof raw === "string" ? JSON.parse(raw) : raw);
}
