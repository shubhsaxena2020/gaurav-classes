/**
 * memory_propose: remember one preference (or one short note) for later. Writes memory, so it previews first and runs only from the Confirm
 * card; it is never offered once the run has read uploaded or web content (requiresClean), and the commit re-checks that. See memory/store.ts.
 */
import { z } from "zod";
import { defineHarnessTool } from "../core/tool";
import { checkMemory, commitMemory, PREF_LABEL, MEMORY_KEYS } from "../memory";

const Input = z.object({ scope: z.enum(["user", "centre"]).default("user"), key: z.enum(MEMORY_KEYS), value: z.string().min(1).max(400), ttlDays: z.number().int().min(1).max(365).optional() }).strict();
type In = z.infer<typeof Input>;
const Output = z.object({ saved: z.boolean(), id: z.string().max(60).optional(), message: z.string().max(240) });
type Out = z.infer<typeof Output>;

export default defineHarnessTool<In, Out, In>({
  name: "memory_propose",
  description: "Remember one thing for next time: a usual batch, options per question, paper difficulty, report format, or a short note. Shows exactly what will be saved and waits for Confirm.",
  version: 1,
  perm: "assistant.use",
  input: Input,
  output: Output,
  capability: "write_domain",
  data: { reads: ["D0"], emits: "D0" },
  taint: { produces: false, requiresClean: true },
  cost: { estSeconds: 0.3 },
  concurrency: "serial",
  idempotent: false,
  async prepare(ctx, input) {
    if (ctx.ledger.influenced || ctx.ledger.sawUntrusted) return { kind: "error", message: "Memory cannot be saved from a request that read uploaded or web content." };
    const c = await checkMemory(ctx.db, ctx.authority, input, ctx.now);
    if (!c.ok) return { kind: "error", message: c.reason };
    const { change } = c;
    const lines = [
      { label: "What", value: PREF_LABEL[change.key] },
      { label: "Saved value", value: change.value },
      { label: "Visible to", value: change.scope === "centre" ? "All staff" : "Only you" },
      { label: "Kept for", value: `${change.ttlDays} days, then it is removed` },
    ];
    if (change.replaces) lines.push({ label: "Replaces", value: change.replaces.value });
    return { kind: "preview", payload: { ...input, value: change.value, ttlDays: change.ttlDays }, preview: { title: "Remember this", lines, warnings: change.kind === "note" ? ["A note is shown to the assistant as plain information only. It cannot change how the assistant behaves."] : undefined } };
  },
  async run(ctx, payload) {
    if (!ctx.actionId) return { saved: false, message: "Memory is saved only from a confirmed action." };
    const r = await commitMemory(ctx.db, ctx.authority, payload, { actionId: ctx.actionId, runId: ctx.runId, now: ctx.now, ip: ctx.ip, influenced: ctx.ledger.influenced || ctx.ledger.sawUntrusted });
    return r.ok ? { saved: true, id: r.id, message: r.replayed ? "Already saved." : "Saved." } : { saved: false, message: r.reason.slice(0, 240) };
  },
  render(o) {
    return [{ type: "result", title: "Memory", text: o.message }];
  },
});
