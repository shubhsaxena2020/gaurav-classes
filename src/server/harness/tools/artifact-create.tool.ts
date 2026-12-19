/**
 * artifact_create_document: turn an existing TEST into a private question paper or answer key (PDF or CSV). Model-free: the model names a
 * test id; the server reads the questions and builds the document itself.
 *  - There is no model-written body, no free source, no extra audience, no HTML and no student/private report in Release 1.
 *  - Staging checks the author's CURRENT rights to the test's batch; saving rechecks them with the source digest in the same transaction
 *    that inserts the file; every download rechecks them again (H3-01).
 *  - The result is an opaque reference with a CODE-OWNED label. The caller's display name never reaches the model (H3-06).
 *  - Deadline and cancellation are honoured before render, under the reservation lock and as the last statement before commit.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { getDb } from "@/db";
import { ArtifactRefSchema } from "../core/contract";
import { defineHarnessTool } from "../core/tool";
import { ARTIFACT_KINDS } from "../artifacts/limits";
import { CONTENT_KINDS } from "../artifacts/stage";

const LABEL = { paper: "Question paper", key: "Answer key" } as const;

export default defineHarnessTool({
  name: "artifact_create_document",
  description: "Create a private question paper or answer key (PDF or CSV) from an existing test. Returns an artifact reference; the file is downloaded through the signed-in session only.",
  version: 3,
  perm: "assistant.use",
  input: z.object({
    /** The id of an existing test the author may manage. */
    testId: z.string().uuid(),
    kind: z.enum(ARTIFACT_KINDS),
    /** `paper` never contains keys; `key` is teacher-only. */
    contentKind: z.enum(CONTENT_KINDS),
    /** Server-side display name only. Never returned to the model. */
    name: z.string().min(1).max(120),
  }).strict(),
  output: z.object({ artifact: ArtifactRefSchema.extend({ artifactId: ArtifactRefSchema.shape.artifactId.max(44), name: z.enum(["Question paper", "Answer key"]) }), downloadPath: z.string().max(80) }),
  capability: "write_artifact",
  data: { reads: ["D0", "D1", "D2"], emits: "D0" },
  taint: { produces: false },
  cost: { estSeconds: 5 },
  concurrency: "serial",
  idempotent: false,
  async run(ctx, input) {
    // Heavy modules are imported here, at execution time only.
    const [{ createArtifact }, { stageTestDocument }, { loadAuthorityFromDb }] = await Promise.all([import("../artifacts/service"), import("../artifacts/stage"), import("../artifacts/acl")]);
    if (!ctx.runId) throw new Error("artifact_create_document needs a run id");
    if (ctx.deadline.signal.aborted || Date.now() >= ctx.deadline.at) throw new Error("run cancelled or past its deadline");
    const db = await getDb();
    const manifest = await stageTestDocument(db, { authority: ctx.authority, runId: ctx.runId, purpose: ctx.actor.purpose, heldPrivate: ctx.ledger.heldPrivate, tainted: ctx.ledger.sawUntrusted, testId: input.testId, contentKind: input.contentKind, now: ctx.now });
    const effectKey = `${ctx.runId}:${createHash("sha256").update(JSON.stringify([input.testId, input.kind, input.contentKind])).digest("hex").slice(0, 32)}`;
    const ref = await createArtifact(db, loadAuthorityFromDb, { kind: input.kind, name: input.name, manifest, effectKey, signal: ctx.deadline.signal, deadlineAt: ctx.deadline.at }, ctx.now);
    return { artifact: { artifactId: ref.artifactId, kind: ref.kind, bytes: ref.bytes, name: LABEL[input.contentKind] }, downloadPath: `/api/harness/artifacts/${ref.artifactId}` };
  },
});
