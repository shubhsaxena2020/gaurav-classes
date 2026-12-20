/**
 * The live rights check for a WP-08 reissue, run at save (inside the save transaction) and at EVERY download (inside the release
 * transaction). The audience is the issuing staff member alone. They must STILL hold the source permission, and the student/receipt/certificate
 * must STILL be inside what their scope may see (a teacher unassigned from the student's batch, an admin moved off the branch, a deactivated
 * branch, a student removed: all deny the old file). The file itself is frozen at issue, so the data is not re-read, only the right to it.
 */
import type { DB } from "@/db";
import { makeScope } from "@/server/scope";
import { authorizeEffect, type Authority } from "../core/contract";
import type { Decision } from "../artifacts/acl";
import type { StoredManifest } from "../artifacts/stage";
import { isOpsKind, OPS_PERM } from "./kinds";
import { opsRights } from "./projections";

export async function decideOps(db: DB, auth: Authority, m: StoredManifest): Promise<Decision> {
  if (m.sourceKind !== "ops" || !isOpsKind(m.contentKind) || !m.sourceId) return { ok: false, why: "bad_manifest" };
  const perm = OPS_PERM[m.contentKind];
  if (m.sourcePerm !== perm || !authorizeEffect(auth, perm)) return { ok: false, why: "source_permission" };
  if (m.requires.length !== 1 || !m.requires[0].startsWith("student:")) return { ok: false, why: "bad_manifest" };
  const scope = makeScope({ id: auth.actorId, name: "", role: auth.role, branchIds: auth.branchIds });
  const r = await opsRights(db, scope, m.contentKind, m.sourceId);
  if (!r || m.requires[0] !== `student:${r.studentId}`) return { ok: false, why: "right_revoked" };
  return { ok: true };
}
