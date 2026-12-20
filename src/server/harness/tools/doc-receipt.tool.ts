/**
 * doc_receipt_reissue: single-student reissue of a fee receipt (PDF).
 * Model-free: the model names one id; the server checks the caller's rights on it, builds the body from the centre's own records and
 * returns an opaque reference. See ops/projections.ts and ops/issue.ts. One document per call, no batch mode.
 */
import { z } from "zod";
import { defineHarnessTool } from "../core/tool";
import { authorizeEffect } from "../core/contract";
import { OPS_PERM } from "../ops/kinds";
import { OpsOutput, type OpsOut } from "../ops/output";

const Input = z.object({ paymentId: z.string().uuid() }).strict();
type In = z.infer<typeof Input>;

export default defineHarnessTool<In, OpsOut>({
  name: "doc_receipt_reissue",
  description: "Reissue one fee receipt as a private PDF copy. Admins only. The copy shows the figures recorded when the original was issued and states who reissued it and when.",
  version: 1,
  perm: OPS_PERM.receipt,
  input: Input,
  output: OpsOutput,
  capability: "write_artifact",
  data: { reads: ["D0", "D1", "D2"], emits: "D0" },
  taint: { produces: false },
  cost: { estSeconds: 4 },
  concurrency: "serial",
  idempotent: false,
  async run(ctx, input) {
    if (!authorizeEffect(ctx.authority, OPS_PERM.receipt)) return { ok: false, code: "not_available", reason: "Your role cannot use this document." };
    const { issueOpsDocument } = await import("../ops/issue");
    return issueOpsDocument(ctx, "receipt", input.paymentId);
  },
  render(o) {
    return [{ type: "result", title: "Document", text: o.ok ? `${o.original}: a private PDF copy is ready to download.` : o.reason }];
  },
});
