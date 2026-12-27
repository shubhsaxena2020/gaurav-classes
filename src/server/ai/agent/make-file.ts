import { WorkResults } from "./work";
import { defineTool, registerTool, type ToolCtx } from "./tools";
import { fileSpec, resolveSpec, type DocumentSpec, type Spec } from "./documents/spec";
import { checkNumbers } from "./answer";
import { UserError } from "@/lib/errors";
import { createFile } from "./documents/store";
import { loadPaper } from "./documents/paper";
import { reportDocument } from "./documents/report";
import { meeting } from "./documents/meeting";
import { listBranches } from "@/server/branches";

export async function makeFile(ctx: ToolCtx, args: Spec) {
  if (args.format === "pptx" && (args.blocks.some(b => b.type === "parents_meeting") ||
    /\bparents?['’]?\s*(?:teacher[s]?\s*)?meeting\b|\bptm\b/i.test([ctx.userText, args.title, args.subtitle].join(" ")))) {
    return createFile(ctx, await meeting(ctx), args.format, { spec: { format: "pptx", title: "Parents’ meeting", blocks: [{ type: "parents_meeting" }] }, sources: [] });
  }
  const results = ctx.results ?? new WorkResults();
  const refs = new Set(args.blocks.flatMap(b => "ref" in b ? [b.ref] : b.type === "stats" ? b.items.map(s => s.ref) : []).map(s => s.toUpperCase()));
  const records = results.all().filter(r => refs.has(r.ref));
  const prose = [args.title, args.subtitle, ...args.blocks.flatMap(b => "text" in b ? [b.text] :
    b.type === "list" ? b.items : b.type === "stats" ? b.items.map(i => i.label) : b.type === "table" ? [b.caption] : [])].join("\n");
  if (!args.blocks.some(b => b.type === "questions")) {
    const evidence = results.all().map(r => [r.rows.length, r.rows, r.columns.filter(c => c.type === "rupees").map(c =>
      r.rows.reduce((s, row) => s + Math.round(Number(row[c.key]) * 100), 0) / 100)]);
    const { unknown } = checkNumbers(prose, [ctx.userText, JSON.stringify(evidence)].join("\n"));
    if (unknown.length) throw new UserError("Unverified number in the file: " + unknown.join(", ") + ". Check the records or use a stats block.");
  }
  const only = args.blocks.length === 1 && args.blocks[0].type === "person_report";
  const phones = args.blocks.some(b => b.type === "fee_reminders")
    ? new Map((await listBranches(ctx.db, ctx.scope)).map(b => [b.name, b.phone])) : undefined;
  let person: DocumentSpec | undefined;
  const doc = await resolveSpec(args, results, ctx.now, q => loadPaper(ctx, q), async r => {
    const { name, kind } = r.source.args;
    const report = await reportDocument(ctx, { tool: "person_report", args: { name, kind } });
    if (only) person = report;
    return report.blocks;
  }, phones);
  const question = args.blocks[0];
  if (question.type === "questions" && !question.key_only && (question.with_answers ||
    /\b(?:with|and|plus|include)\s+(?:an?\s+|the\s+)?(?:answer\s*key|answers|solutions)\b/i.test(ctx.userText ?? ""))) {
    const paper: Spec = { ...args, blocks: [{ ...question, with_answers: false }] };
    const key: Spec = { ...args, blocks: [{ ...question, key_only: true, with_answers: false }] };
    const answers = await resolveSpec(key, results, ctx.now, q => loadPaper(ctx, q));
    const card = await createFile(ctx, doc, args.format, { spec: paper, sources: [] });
    const answerKey = await createFile(ctx, answers, args.format, { spec: key, sources: [] });
    return { ...card, answerKey };
  }
  return createFile(ctx, person ?? doc, args.format, { spec: args, sources: records.map(({ ref, source }) => ({ ref, source })) });
}

registerTool(defineTool({
  name: "make_file", perm: "assistant.use", kind: "read", schema: fileSpec,
  description: "Make a downloadable file. Use query_data or person_report refs, never type rows or numbers. Use parents_meeting alone for a group-safe PowerPoint. For fee_reminders, attendance_register, marksheet or daily_receipts use ungrouped fees, attendance (one batch and month), test_results (one test) or payments refs with all columns. For a saved test use questions alone, sets e.g. [A,B,C], with_answers for both files in one call or key_only for just the key.",
  async prepare(ctx, args) {
    const card = await makeFile(ctx, args);
    return { kind: "answer", card, model: { ready: true, format: card.format, bytes: card.bytes, parts: card.parts, separateKey: "answerKey" in card } };
  },
}));
