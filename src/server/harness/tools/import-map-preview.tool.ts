/**
 * import_map_preview: a DRY RUN of an uploaded table against one import kind. It maps the columns (the proposal, or a mapping the person chose),
 * checks every row with the same rules as the forms, and returns counts only. It writes nothing, not even the import review rows: those are staged
 * by the person on the import page (`stageMappedImport`), and applying them is the existing admin Confirm. The file's own text never reaches the
 * model: failures are summarised as counts per column and masked reason templates.
 */
import { z } from "zod";
import { defineHarnessTool, labelled } from "../core/tool";
import { centreBranchId, dryRunMapped, getUpload, parseCsv, proposeMapping, toMapping, type Mapping } from "../ingest";

const Input = z
  .object({
    uploadId: z.string().regex(/^upl_[0-9a-f-]{36}$/),
    kind: z.enum(["students", "batches", "enrolments", "timetable"]),
    /** Optional explicit mapping: our column key to the file's column position (0-based), or null. Omit to use the proposal. */
    mapping: z.record(z.string().max(40), z.number().int().min(0).max(49).nullable()).optional(),
  })
  .strict();
type In = z.infer<typeof Input>;
const Output = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    kind: z.enum(["students", "batches", "enrolments", "timetable"]),
    mappingConfirmed: z.boolean(),
    rows: z.number().int().min(0),
    wouldAdd: z.number().int().min(0),
    wouldUpdate: z.number().int().min(0),
    alreadyThere: z.number().int().min(0),
    withProblems: z.number().int().min(0),
    problemColumns: z.array(z.object({ column: z.string().max(40), count: z.number().int() })).max(8),
    problemKinds: z.array(z.object({ reason: labelled(z.string().max(160), "untrusted"), count: z.number().int() })).max(8),
    nextStep: z.string().max(200),
  }),
  z.object({ ok: z.literal(false), reason: labelled(z.string().max(240), "untrusted") }),
]);
type Out = z.infer<typeof Output>;

export default defineHarnessTool<In, Out>({
  name: "import_map_preview",
  description: "Dry run: check an uploaded students, batches, enrolments or timetable file against the import rules and report how many rows would be added, are already there, or have problems. Nothing is imported or saved.",
  version: 1,
  perm: "imports.manage",
  input: Input,
  output: Output,
  capability: "read_untrusted",
  data: { reads: ["D2", "D3"], emits: "D1" },
  taint: { produces: true },
  cost: { estSeconds: 4 },
  concurrency: "serial",
  idempotent: true,
  async run(ctx, input) {
    const u = await getUpload(ctx.db, ctx.authority, input.uploadId, ctx.now);
    if (!u) return { ok: false, reason: "That file was not found. It may have expired; upload it again." };
    if (u.kind !== "csv" && u.kind !== "xlsx") return { ok: false, reason: "Only CSV and Excel files can be imported." };
    const branchId = await centreBranchId(ctx.db, ctx.scope);
    if (!branchId) return { ok: false, reason: "The centre could not be determined for this account." };
    let mapping: Mapping;
    let confirmed = true;
    if (input.mapping) mapping = input.mapping;
    else {
      const parsed = parseCsv(u.text);
      const p = proposeMapping(input.kind, parsed.header, parsed.rows.slice(0, 200).map((r) => r.cells));
      mapping = toMapping(p);
      confirmed = p.needsConfirmation.length === 0 && p.complete;
    }
    const r = await dryRunMapped(ctx.db, ctx.scope, ctx.authority, { uploadId: u.id, kind: input.kind, branchId, mapping, now: ctx.now });
    if (!r.ok) return { ok: false, reason: r.reason.slice(0, 240) };
    const d = r.result;
    return {
      ok: true,
      kind: d.kind,
      mappingConfirmed: confirmed,
      rows: d.rows,
      wouldAdd: d.new,
      wouldUpdate: d.update,
      alreadyThere: d.exists,
      withProblems: d.error,
      problemColumns: d.errorColumns,
      problemKinds: d.errorKinds,
      nextStep: "Nothing was imported or saved. To go on, the person uses the import form to stage this file, then confirms it on the import page.",
    };
  },
  render(o) {
    if (!o.ok) return [{ type: "result", title: "Import check", text: o.reason }];
    return [{ type: "result", title: "Import check (nothing imported)", columns: ["Rows", "Would add", "Already there", "Problems"], rows: [[String(o.rows), String(o.wouldAdd), String(o.alreadyThere), String(o.withProblems)]] }];
  },
});
