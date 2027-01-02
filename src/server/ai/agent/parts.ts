import { z } from "zod";
import { unused } from "./optional";
import { defineTool, registerTool } from "./tools";

/** One thing the person asked for, as the model itself listed it. */
export type OrderPart = { part: string; done: boolean; reason?: string };

// The list is the model's own plan for this turn. Nothing is read out of the typed words.
registerTool(defineTool({
  name: "order_parts", kind: "read", perm: "assistant.use",
  description: "Keep track of an order with several parts. When one message asks for two or more things that need work (files, lookups, changes, a check to report back), call this in your first step, alongside the other calls, with every part in your own words and done false. Before the final answer call it again with the whole list: done true, or the reason a part cannot be done. It may go in the same reply as the final answer. Not for a single request.",
  schema: z.strictObject({ parts: z.array(z.strictObject({
    part: z.string().trim().min(3).max(200), done: z.boolean(),
    reason: unused(z.string().trim().max(300)).describe("Only for a part that cannot be done: why not, in plain words."),
  })).min(2).max(12) }),
  async prepare(ctx, { parts }) {
    ctx.parts = parts;
    const open = unsettled(parts);
    return { kind: "answer", model: open.length ? { still_to_do: open.map(p => p.part) } : { all_settled: true } };
  },
}));

export const unsettled = (parts: OrderPart[] = []) => parts.filter(p => !p.done && !p.reason);

/** What the person is told about every part that was not done. */
export function notDone(parts: OrderPart[] = []) {
  const lines = parts.filter(p => !p.done).map(p => "- " + p.part + " — " + (p.reason ?? "I did not get to it in this answer. Ask for it again."));
  return lines.length ? "Not done:\n" + lines.join("\n") : "";
}
