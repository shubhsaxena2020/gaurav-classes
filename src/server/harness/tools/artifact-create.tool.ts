/**
 * artifact_create_document: turn a validated DocSpec into a private PDF, CSV or HTML artifact. Model-free: the DocSpec is the input.
 *  - The input carries the DocSpec as bounded JSON TEXT, so its size is capped before any parsing or schema walk (H3-15).
 *  - The manifest is built from typed source references against the author's CURRENT authority (stageManifest); nothing here lets a
 *    caller supply ACL, sensitivity or requires. Delivery re-checks the source permission and object rights (H3-01).
 *  - The result is an opaque reference with a CODE-OWNED label. The caller's display name never reaches the model (H3-06).
 *  - Deadline and cancellation are honoured before render, before reservation and before write; retries reuse one effect key (H3-07/08).
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { getDb } from "@/db";
import { ArtifactRefSchema } from "../core/contract";
import { defineHarnessTool } from "../core/tool";
import { LIMITS, ARTIFACT_KINDS } from "../artifacts/limits";
import { CONTENT_KINDS, SOURCE_PERMS } from "../artifacts/stage";

const LABEL = { report: "Report", paper: "Question paper", key: "Answer key" } as const;
const Right = z.object({ kind: z.enum(["batch", "branch"]), id: z.string().uuid() });

export default defineHarnessTool({
  name: "artifact_create_document",
  description: "Create a private document (PDF, CSV or HTML) from a structured DocSpec, sourced from named batches or branches. Returns an artifact reference; the file is downloaded through the signed-in session only.",
  version: 2,
  perm: "assistant.use",
  input: z.object({
    /** DocSpec as JSON text, capped before it is parsed. */
    spec: z.string().min(2).max(LIMITS.docSpecBytes),
    kind: z.enum(ARTIFACT_KINDS),
    /** `paper` never contains keys; `key` is teacher-only. Papers and keys must be sourced from tests.manage and a batch. */
    contentKind: z.enum(CONTENT_KINDS).default("report"),
    source: z.object({ perm: z.enum(Object.keys(SOURCE_PERMS) as [keyof typeof SOURCE_PERMS, ...(keyof typeof SOURCE_PERMS)[]]), rights: z.array(Right).min(1).max(50) }),
    extraAudience: z.array(z.string().uuid()).max(20).default([]),
    /** Server-side display name only. Never returned to the model. */
    name: z.string().min(1).max(120),
  }),
  output: z.object({ artifact: ArtifactRefSchema.extend({ artifactId: ArtifactRefSchema.shape.artifactId.max(44), name: z.enum(["Report", "Question paper", "Answer key"]) }), downloadPath: z.string().max(80) }),
  capability: "write_artifact",
  data: { reads: ["D0", "D1", "D2"], emits: "D0" },
  taint: { produces: false },
  cost: { estSeconds: 5 },
  concurrency: "serial",
  idempotent: false,
  async run(ctx, input) {
    // Heavy modules are imported here, at execution time only.
    const [{ createArtifact }, { artifactBucket }, { stageManifest }, { loadAuthorityFromDb }] = await Promise.all([
      import("../artifacts/service"), import("../artifacts/runtime"), import("../artifacts/stage"), import("../artifacts/acl"),
    ]);
    if (!ctx.runId) throw new Error("artifact_create_document needs a run id");
    if (ctx.deadline.signal.aborted || Date.now() >= ctx.deadline.at) throw new Error("run cancelled or past its deadline");
    const db = await getDb();
    const loadAuthority = loadAuthorityFromDb(db);
    const manifest = await stageManifest(db, {
      authority: ctx.authority,
      loadAuthority,
      runId: ctx.runId,
      purpose: ctx.actor.purpose,
      contentKind: input.contentKind,
      source: input.source,
      heldPrivate: ctx.ledger.heldPrivate,
      tainted: ctx.ledger.sawUntrusted,
      extraAudience: input.extraAudience,
      now: ctx.now,
    });
    const effectKey = `${ctx.runId}:${createHash("sha256").update(JSON.stringify([input.spec, input.kind, input.contentKind, input.source, input.extraAudience])).digest("hex").slice(0, 32)}`;
    const ref = await createArtifact(db, artifactBucket(), { spec: input.spec, kind: input.kind, name: input.name, manifest, effectKey, signal: ctx.deadline.signal, deadlineAt: ctx.deadline.at }, ctx.now);
    return { artifact: { artifactId: ref.artifactId, kind: ref.kind, bytes: ref.bytes, name: LABEL[input.contentKind] }, downloadPath: `/api/harness/artifacts/${ref.artifactId}` };
  },
});
