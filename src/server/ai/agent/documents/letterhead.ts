import { and, eq } from "drizzle-orm";
import type { DB } from "@/db";
import { agentWork } from "@/db/schema";
import { AuthzError, UserError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { listBranches } from "@/server/branches";
import type { Scope } from "@/server/scope";

const key = { kind: "letterhead", ref: "settings" };
type Letterhead = { logo?: string; signature?: string };

export const cleanHeader = (s?: string) => s?.trim().replace(/^to be confirmed$/i, "") || undefined;

export async function letterhead(db: DB, branchId: string): Promise<Letterhead> {
  const [row] = await db.select({ data: agentWork.data }).from(agentWork).where(and(
    eq(agentWork.branchId, branchId), eq(agentWork.kind, key.kind), eq(agentWork.ref, key.ref)));
  return (row?.data ?? {}) as Letterhead;
}

export async function saveLetterhead(db: DB, scope: Scope, form: FormData) {
  if (!can(scope.role, "branches.manage")) throw new AuthzError();
  const [branch] = await listBranches(db, scope);
  if (!branch || branch.id !== form.get("branch")) throw new AuthzError();
  const signature = String(form.get("signature") ?? "").trim();
  if (signature.length > 60 || /[\r\n]/.test(signature)) throw new UserError("Use one line of up to 60 characters.");
  const file = form.get("logo");
  let logo = form.has("remove") ? undefined : (await letterhead(db, branch.id)).logo;
  if (file instanceof File && file.size) {
    const invalid = new UserError("Choose a PNG or JPEG logo under 750 KB and 4 megapixels.");
    if (file.size > 750000) throw invalid;
    const bytes = Buffer.from(await file.arrayBuffer());
    if (!bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) && !(bytes[0] === 255 && bytes[1] === 216)) throw invalid;
    const sharp = (await import("sharp")).default;
    const png = await sharp(bytes, { limitInputPixels: 4000000 }).rotate().resize(160, 160, {
      fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 },
    }).png().toBuffer().catch(() => { throw invalid; });
    logo = "data:image/png;base64," + png.toString("base64");
  }
  const data = { logo, signature: signature || undefined };
  await db.insert(agentWork).values({ ...key, branchId: branch.id, data }).onConflictDoUpdate({
    target: [agentWork.branchId, agentWork.kind, agentWork.ref], set: { data },
  });
}
