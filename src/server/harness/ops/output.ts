/** Model-facing output of the WP-08 tools. Pure (zod only): the tool files import this, never the heavy issue path. */
import { z } from "zod";
import { ArtifactRefSchema } from "../core/contract";
import { OPS_KINDS, OPS_LABEL } from "./kinds";

export const OpsOutput = z.union([
  z.object({
    ok: z.literal(true),
    artifact: ArtifactRefSchema.extend({ artifactId: ArtifactRefSchema.shape.artifactId.max(44), kind: z.literal("pdf"), name: z.enum(OPS_KINDS.map((k) => OPS_LABEL[k]) as [string, ...string[]]) }),
    downloadPath: z.string().max(80),
    /** What this copy was made from, e.g. "Receipt NF-00012". Built by code from ids and counters; contains no name. */
    original: z.string().max(80),
  }).strict(),
  z.object({ ok: z.literal(false), code: z.enum(["not_available", "busy", "failed"]), reason: z.string().max(160) }).strict(),
]);
export type OpsOut = z.infer<typeof OpsOutput>;
