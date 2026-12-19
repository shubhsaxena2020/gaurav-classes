/**
 * artifact_create_document: turn a validated DocSpec into a private PDF, CSV or HTML artifact. Model-free (the DocSpec is the
 * input; no renderer runs until `run`, and the renderer is dynamically imported by createArtifact's render index).
 * The artifact is private to the requesting actor; widening the audience is a separate, deterministic, authorised step.
 */
import { z } from "zod";
import { getDb } from "@/db";
import { ArtifactRefSchema } from "../core/contract";
import { defineHarnessTool } from "../core/tool";
import { DocSpecSchema } from "../artifacts/docspec";
import { ARTIFACT_KINDS } from "../artifacts/limits";

export default defineHarnessTool({
  name: "artifact_create_document",
  description: "Create a private document (PDF, CSV or HTML) from a structured DocSpec. Returns an artifact reference; the file is downloaded through the signed-in session only.",
  version: 1,
  perm: "assistant.use",
  input: z.object({
    spec: DocSpecSchema,
    kind: z.enum(ARTIFACT_KINDS),
    /** `teacher` includes answer keys and solutions; `student` never does. */
    audience: z.enum(["student", "teacher"]).default("student"),
    name: z.string().min(1).max(120),
  }),
  output: z.object({ artifact: ArtifactRefSchema.extend({ artifactId: ArtifactRefSchema.shape.artifactId.max(44) }), downloadPath: z.string().max(80) }),
  capability: "write_artifact",
  data: { reads: ["D0", "D1"], emits: "D0" },
  taint: { produces: false },
  cost: { estSeconds: 5 },
  concurrency: "serial",
  idempotent: false,
  async run(ctx, input) {
    // Heavy modules are imported here, at execution time only.
    const [{ createArtifact }, { artifactBucket }] = await Promise.all([import("../artifacts/service"), import("../artifacts/runtime")]);
    if (!ctx.runId) throw new Error("artifact_create_document needs a run id");
    const ref = await createArtifact(await getDb(), artifactBucket(), {
      spec: input.spec,
      kind: input.kind,
      audience: input.audience,
      name: input.name,
      manifest: {
        ownerActorId: ctx.actor.actorId,
        runId: ctx.runId,
        purpose: ctx.actor.purpose.slice(0, 64),
        // Anything built from private data in this run is at least D2; it stays private to the owner either way.
        sensitivity: ctx.ledger.heldPrivate ? "D2" : "D1",
        acl: { kind: "actors", actorIds: [ctx.actor.actorId] },
        tainted: ctx.ledger.sawUntrusted,
        requires: [],
      },
    }, ctx.now);
    return { artifact: ref, downloadPath: `/api/harness/artifacts/${ref.artifactId}` };
  },
});
