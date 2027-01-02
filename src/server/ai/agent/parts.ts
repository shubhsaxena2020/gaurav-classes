import { z } from "zod";
import { unused } from "./optional";
import { defineTool, registerTool } from "./tools";

/** One thing the person asked for, as the model itself listed it. */
export type OrderPart = { part: string; done: boolean; reason?: string; /** exam questions this part must hold */ questions?: number };

// The list is the model's own plan for this turn. Nothing is read out of the typed words.
registerTool(defineTool({
  name: "order_parts", kind: "read", perm: "assistant.use",
  description: "Keep track of an order with several parts. An order is work that makes files or changes something, or takes more than one turn. When one message asks for two or more such things, call this in your first step, alongside the other calls, with every part in your own words and done false. Before the final answer call it again with the whole list: done true, or the reason a part cannot be done. It may go in the same reply as the final answer. Also call it for a single request for a set number of exam questions, with that number in questions. Not for any other single request. Never call it for things that are only answered from records or knowledge, however many are asked in one message: read and answer them directly.",
  schema: z.strictObject({ parts: z.array(z.strictObject({
    part: z.string().trim().min(3).max(200), done: z.boolean(),
    reason: unused(z.string().trim().max(300)).describe("Only for a part that cannot be done: why not, in plain words."),
    only_answer: unused(z.boolean()).describe("True for a part that is only a question answered in the reply: no file, change or written work."),
    questions: unused(z.number().int().min(1).max(200)).describe("How many exam questions this part asks for, only on the part that writes them. It counts as done only when that many are saved."),
  })).min(1).max(12) }),
  async prepare(ctx, { parts }) {
    // Questions are not an order: nothing is kept, so no order card or job follows them.
    if (!ctx.parts && !ctx.papers?.length && parts.every(p => p.only_answer))
      return { kind: "answer", model: { not_an_order: true, instruction: "These are questions, not an order. Read what is needed and answer in the reply. Do not call order_parts again." } };
    // A count given once stays, so a later list cannot shrink what was ordered.
    const counts = (ctx.parts ?? []).flatMap(p => p.questions ? [p.questions] : []);
    parts.forEach(p => { if (p.questions) counts.splice(counts.indexOf(p.questions), 1); });
    ctx.parts = [...parts, ...counts.map(n => ({ part: "Write the " + n + " questions", done: false, questions: n }))];
    const open = unsettled(ctx.parts);
    return { kind: "answer", model: open.length ? { still_to_do: open.map(p => p.part) } : { all_settled: true } };
  },
}));

export const unsettled = (parts: OrderPart[] = []) => parts.filter(p => !p.done && !p.reason);

/** What the person is told about every part that was not done. A shared reason is said once, not on every line. */
export function notDone(parts: OrderPart[] = [], why?: string) {
  const left = parts.filter(p => !p.done);
  const lines = left.map(p => "- " + p.part + (p.reason ? " — " + p.reason : ""));
  if (left.some(p => !p.reason)) lines.push(why ? "Why: " + why : "I did not get to these in this answer. Ask for them again.");
  return lines.length ? "Not done:\n" + lines.join("\n") : "";
}
