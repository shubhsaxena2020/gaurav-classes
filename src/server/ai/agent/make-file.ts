import { WorkResults } from "./work";
import { defineTool, registerTool, type ToolCtx } from "./tools";
import { fileSpec, resolveSpec, type Spec } from "./documents/spec";
import { checkNumbers } from "./answer";
import { UserError } from "@/lib/errors";
import { createFile } from "./documents/store";
import { loadPaper } from "./documents/paper";
import { reportDocument } from "./documents/report";

export async function makeFile(ctx: ToolCtx, args: Spec) {
  const results = ctx.results ?? new WorkResults();
  const refs = new Set(args.blocks.flatMap(b => "ref" in b ? [b.ref] : b.type === "stats" ? b.items.map(s => s.ref) : []).map(s => s.toUpperCase()));
  const records = results.all().filter(r => refs.has(r.ref));
  const prose = [args.title, args.subtitle, ...args.blocks.flatMap(b => "text" in b ? [b.text] :
    b.type === "list" ? b.items : b.type === "stats" ? b.items.map(i => i.label) : b.type === "table" ? [b.caption] : [])].join("\n");
  if (results.all().length) {
    const evidence = results.all().map(r => [r.rows.length, r.rows, r.columns.filter(c => c.type === "rupees").map(c =>
      r.rows.reduce((s, row) => s + Math.round(Number(row[c.key]) * 100), 0) / 100)]);
    const { unknown } = checkNumbers(prose, [ctx.userText, JSON.stringify(evidence)].join("\n"));
    if (unknown.length) throw new UserError("Unverified number in the file: " + unknown.join(", ") + ". Check the records or use a stats block.");
  }
  const doc = await resolveSpec(args, results, ctx.now, q => loadPaper(ctx, q), async r => {
    const { name, kind } = r.source.args;
    return (await reportDocument(ctx, { tool: "person_report", args: { name, kind } })).blocks;
  });
  return createFile(ctx, doc, args.format, { spec: args, sources: records.map(({ ref, source }) => ({ ref, source })) });
}

registerTool(defineTool({
  name: "make_file", perm: "assistant.use", kind: "read", schema: fileSpec,
  description: "Make a private downloadable file. Use query_data or person_report refs for tables, charts and stats. Use column keys, never type rows or numbers. For a saved test use questions with its title or ID. Use key_only for a separate answer key.",
  async prepare(ctx, args) {
    const card = await makeFile(ctx, args);
    return { kind: "answer", card, model: { ready: true, format: card.format, bytes: card.bytes, parts: card.parts } };
  },
}));
