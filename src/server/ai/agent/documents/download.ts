import { and, eq, gt, lte } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/db";
import { agentWork } from "@/db/schema";
import { can } from "@/lib/permissions";
import { viewerContext } from "@/server/access";
import type { Scope } from "@/server/scope";
import { aiScope } from "../call";
import { authRevision } from "../lifecycle";
import { formats, type Format } from "./spec";

export const kind = "assistant_file";
export const expiry = () => new Date(Date.now() - 30 * 86400000);
const types: Record<Format, string> = {
  pdf: "application/pdf", csv: "text/csv; charset=utf-8",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
const stored = z.object({ format: formats, name: z.string(), size: z.number(), base64: z.string(),
  revision: z.string(), branches: z.array(z.string()), student: z.string().optional() });

export async function download(db: DB, scope: Scope, id: string, view: boolean) {
  if (!can(scope.role, "assistant.use") || !z.uuid().safeParse(id).success) return null;
  const [row] = await db.select({ data: agentWork.data }).from(agentWork).where(and(
    eq(agentWork.id, id), eq(agentWork.userId, scope.userId), eq(agentWork.kind, kind),
    eq(agentWork.ref, "export:" + id), gt(agentWork.createdAt, expiry())));
  const file = stored.safeParse(row?.data);
  if (!file.success) {
    await db.delete(agentWork).where(and(eq(agentWork.id, id), eq(agentWork.userId, scope.userId),
      eq(agentWork.kind, kind), eq(agentWork.ref, "export:" + id), lte(agentWork.createdAt, expiry())));
    return null;
  }
  const f = file.data;
  if (f.revision !== await authRevision(db, scope.userId)) return null;
  const current = await aiScope(db, scope, "assistant");
  if (!f.branches.every(b => current.branchIds.includes(b))) return null;
  if (f.student && (await viewerContext(db, { id: scope.userId, role: scope.role }, f.student))?.studentId !== f.student) return null;
  const disposition = view && f.format === "pdf" ? "inline" : "attachment";
  const fallback = f.name.replace(/[^a-zA-Z0-9 _.-]/g, "_");
  const encoded = encodeURIComponent(f.name).replace(/[()']/g, c => "%" + c.charCodeAt(0).toString(16));
  return new Response(new Uint8Array(Buffer.from(f.base64, "base64")), { headers: {
    "Content-Type": types[f.format], "Content-Length": String(f.size), "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff", "Content-Disposition": disposition + '; filename="' + fallback + '"; filename*=UTF-8\'\'' + encoded,
  } });
}
