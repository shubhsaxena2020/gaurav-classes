/** memory_retire: stop remembering one saved item. Previews, then runs from the Confirm card. Own items; a centre item only by an admin. */
import { z } from "zod";
import { defineHarnessTool } from "../core/tool";
import { listMemory, retireMemory, PREF_LABEL, type MemoryKey } from "../memory";

const Input = z.object({ id: z.string().regex(/^mem_[0-9a-f-]{36}$/) }).strict();
type In = z.infer<typeof Input>;
const Output = z.object({ retired: z.boolean(), message: z.string().max(200) });
type Out = z.infer<typeof Output>;

export default defineHarnessTool<In, Out, In>({
  name: "memory_retire",
  description: "Stop remembering one saved item. Shows what will be forgotten and waits for Confirm.",
  version: 1,
  perm: "assistant.use",
  input: Input,
  output: Output,
  capability: "write_domain",
  data: { reads: ["D0"], emits: "D0" },
  taint: { produces: false, requiresClean: true },
  cost: { estSeconds: 0.2 },
  concurrency: "serial",
  idempotent: false,
  async prepare(ctx, input) {
    const item = (await listMemory(ctx.db, ctx.authority, { includeNotes: true, now: ctx.now })).find((m) => m.id === input.id);
    if (!item) return { kind: "error", message: "That item was not found." };
    return { kind: "preview", payload: input, preview: { title: "Forget this", lines: [{ label: "What", value: PREF_LABEL[item.key as MemoryKey] ?? "Note" }, { label: "Value", value: item.value }, { label: "Visible to", value: item.scope === "centre" ? "All staff" : "Only you" }] } };
  },
  async run(ctx, payload) {
    if (!ctx.actionId) return { retired: false, message: "Memory is changed only from a confirmed action." };
    const r = await retireMemory(ctx.db, ctx.authority, payload.id, ctx.now, ctx.ip);
    return { retired: r.ok, message: r.ok ? "Forgotten." : (r.reason ?? "That item was not found.").slice(0, 200) };
  },
  render(o) {
    return [{ type: "result", title: "Memory", text: o.message }];
  },
});
