/**
 * file_inspect: look at an uploaded file the person already gave the system, and say what it is: type, size, rows and a column-mapping guess per
 * import kind. The file's own text NEVER reaches the model: only counts, our own column names and yes/no flags. The call still counts as reading
 * untrusted content, so the run is marked influenced and can no longer prepare any write (the lineage rule), whatever the output holds.
 */
import { z } from "zod";
import { defineHarnessTool } from "../core/tool";
import { getUpload, isUploadId, readyForUse, parseCsv, proposeMapping, type MappingProposal } from "../ingest";
import { IMPORT_KINDS, type ImportKind } from "@/server/import-kinds";

const Input = z.object({ uploadId: z.string().regex(/^upl_[0-9a-f-]{36}$/) }).strict();
type In = z.infer<typeof Input>;
const Guess = z.object({ kind: z.enum(["students", "batches", "enrolments", "timetable"]), complete: z.boolean(), mappedColumns: z.number().int().min(0), totalColumns: z.number().int().min(0), needsConfirmation: z.array(z.string().max(40)).max(12), missingRequired: z.array(z.string().max(40)).max(12) });
const Output = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    fileKind: z.enum(["csv", "text", "xlsx", "docx", "pptx", "image"]),
    pages: z.number().int().min(0),
    chars: z.number().int().min(0),
    rows: z.number().int().min(0),
    columns: z.number().int().min(0),
    readyForUse: z.boolean(),
    bestGuess: Guess.nullable(),
    guesses: z.array(Guess).max(4),
  }),
  z.object({ ok: z.literal(false), reason: z.string().max(200) }),
]);
type Out = z.infer<typeof Output>;

const guess = (p: MappingProposal) => ({
  kind: p.kind,
  complete: p.complete,
  mappedColumns: p.columns.filter((c) => c.index !== null).length,
  totalColumns: p.columns.length,
  needsConfirmation: p.needsConfirmation,
  missingRequired: p.columns.filter((c) => c.required && c.index === null).map((c) => c.key),
});

export default defineHarnessTool<In, Out>({
  name: "file_inspect",
  description: "Describe an uploaded file: its type, size, number of rows and columns, and which import (students, batches, enrolments, timetable) its columns best fit. It does not show the file's text and changes nothing.",
  version: 1,
  perm: "assistant.use",
  input: Input,
  output: Output,
  capability: "read_untrusted",
  data: { reads: ["D2", "D3"], emits: "D1" },
  taint: { produces: true },
  cost: { estSeconds: 1 },
  concurrency: "serial",
  idempotent: true,
  async run(ctx, input) {
    if (!isUploadId(input.uploadId)) return { ok: false, reason: "That file was not found." };
    const u = await getUpload(ctx.db, ctx.authority, input.uploadId, ctx.now);
    if (!u) return { ok: false, reason: "That file was not found. It may have expired; upload it again." };
    const kind = u.kind as "csv" | "text" | "xlsx" | "docx" | "pptx" | "image";
    const base = { ok: true as const, fileKind: kind, pages: u.pages, chars: u.text.length, readyForUse: readyForUse(u) };
    if (kind !== "csv" && kind !== "xlsx") return { ...base, rows: 0, columns: 0, bestGuess: null, guesses: [] };
    let parsed;
    try {
      parsed = parseCsv(u.text);
    } catch {
      return { ok: false, reason: "The table in that file could not be read." };
    }
    const sample = parsed.rows.slice(0, 200).map((r) => r.cells);
    const guesses = IMPORT_KINDS.map((k: ImportKind) => guess(proposeMapping(k, parsed.header, sample)));
    const rank = (g: ReturnType<typeof guess>) => (g.complete ? 1000 : 0) + g.mappedColumns * 10 - g.missingRequired.length;
    const best = [...guesses].sort((a, b) => rank(b) - rank(a))[0];
    return { ...base, rows: parsed.rows.length, columns: parsed.header.length, bestGuess: best && best.mappedColumns > 0 ? best : null, guesses };
  },
  render(o) {
    if (!o.ok) return [{ type: "result", title: "File", text: o.reason }];
    return [{ type: "result", title: "File", text: `${o.fileKind.toUpperCase()}, ${o.rows} rows, ${o.columns} columns.${o.bestGuess ? ` Looks like a ${o.bestGuess.kind} list.` : ""}` }];
  },
});
