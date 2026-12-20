/**
 * The single issue path for the three WP-08 tools: stage (rights + server projection) -> render and save through the WP-03 store -> audit row.
 * Reissues are traceable: the audit row records who (user id and name), when, the kind, the ORIGINAL (receipt label, certificate number or
 * report-card date), the source id, the student id and the new artifact id. It holds ids and a code-owned label only, never a document body.
 * Every later download is audited separately by the artifact route (harness.artifact.download).
 */
import { createHash } from "node:crypto";
import { audit } from "@/lib/audit";
import type { ToolContext } from "../core/tool";
import { OPS_LABEL, type OpsKind } from "./kinds";
import type { OpsOut } from "./output";

const NOT_AVAILABLE: OpsOut = { ok: false, code: "not_available", reason: "That record was not found or is outside your access." };

export async function issueOpsDocument(ctx: ToolContext, kind: OpsKind, sourceId: string): Promise<OpsOut> {
  // Heavy modules are imported at execution time only.
  const [{ createArtifact, BudgetExhausted, SourceChanged }, { stageOpsDocument }, { loadAuthorityFromDb }, { StagingDenied }, { RenderFailed }] = await Promise.all([
    import("../artifacts/store"), import("./stage"), import("../artifacts/acl"), import("../artifacts/stage"), import("../artifacts/render"),
  ]);
  if (!ctx.runId) throw new Error("this tool needs a run id");
  if (ctx.deadline.signal.aborted || Date.now() >= ctx.deadline.at) throw new Error("run cancelled or past its deadline");
  let manifest, projection;
  try {
    ({ manifest, projection } = await stageOpsDocument(ctx.db, { authority: ctx.authority, issuerName: ctx.scope.userName, runId: ctx.runId, purpose: ctx.actor.purpose, kind, sourceId, tainted: ctx.ledger.sawUntrusted, now: ctx.now }));
  } catch (e) {
    if (e instanceof StagingDenied) return NOT_AVAILABLE;
    throw e;
  }
  const effectKey = `${ctx.runId}:${createHash("sha256").update(JSON.stringify([kind, sourceId])).digest("hex").slice(0, 32)}`;
  let ref;
  try {
    ref = await createArtifact(ctx.db, loadAuthorityFromDb, { kind: "pdf", name: OPS_LABEL[kind], manifest, effectKey, signal: ctx.deadline.signal, deadlineAt: ctx.deadline.at }, ctx.now);
  } catch (e) {
    if (e instanceof SourceChanged) return NOT_AVAILABLE;
    if (e instanceof BudgetExhausted) return { ok: false, code: "busy", reason: "The file storage budget is used up. Let old files expire, then try again." };
    if (e instanceof RenderFailed) return { ok: false, code: e.code === "busy" ? "busy" : "failed", reason: "The document could not be produced. Try again in a moment." };
    throw e;
  }
  await audit(ctx.db, {
    userId: ctx.authority.actorId, userName: ctx.scope.userName, branchId: projection.branchId, action: "harness.ops.reissue", entity: kind, entityId: sourceId,
    details: { kind, original: projection.original, studentId: projection.studentId, artifactId: ref.artifactId, runId: ctx.runId, reissuedFrom: sourceId }, ip: ctx.ip,
  });
  return { ok: true, artifact: { artifactId: ref.artifactId, kind: "pdf", bytes: ref.bytes, name: OPS_LABEL[kind] }, downloadPath: `/api/harness/artifacts/${ref.artifactId}`, original: projection.original.slice(0, 80) };
}
