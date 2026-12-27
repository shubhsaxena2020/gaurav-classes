import { WorkResults } from "./work";
import { defineTool, registerTool } from "./tools";
import { fileSpec, resolveSpec } from "./documents/spec";
import { createFile } from "./documents/store";
import { loadPaper } from "./documents/paper";
import { reportDocument } from "./documents/report";

registerTool(defineTool({
  name: "make_file", perm: "assistant.use", kind: "read", schema: fileSpec,
  description: "Make a private downloadable file. Use query_data or person_report refs for tables, charts and stats. Use column keys, never type rows or numbers. For a saved test use questions with its title or ID. Use key_only for a separate answer key.",
  async prepare(ctx, args) {
    const doc = await resolveSpec(args, ctx.results ?? new WorkResults(), ctx.now, q => loadPaper(ctx, q), async r => {
      const { name, kind } = r.source.args;
      return (await reportDocument(ctx, { tool: "person_report", args: { name, kind } })).blocks;
    });
    const card = await createFile(ctx, doc, args.format);
    return { kind: "answer", card, model: { ready: true, format: card.format, bytes: card.bytes, parts: card.parts } };
  },
}));
