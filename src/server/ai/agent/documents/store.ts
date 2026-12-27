import { randomUUID } from "node:crypto";
import { and, eq, lt, sql } from "drizzle-orm";
import { agentWork } from "@/db/schema";
import { AuthzError, UserError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { viewerContext } from "@/server/access";
import { aiScope, assertAiSwitches } from "../call";
import type { FileCard } from "../events";
import { authRevision } from "../lifecycle";
import type { ToolCtx } from "../tools";
import type { DocumentSpec, Format, Output } from "./spec";
import { expiry, kind } from "./download";

const MiB = 1024 * 1024;

export async function render(doc: DocumentSpec, format: Format): Promise<Output> {
  switch (format) {
    case "pdf": return (await import("./pdf")).pdf(doc);
    case "docx": return (await import("./word")).word(doc);
    case "pptx": return (await import("./slides")).slides(doc);
    case "xlsx": return (await import("./sheets")).xlsx(doc);
    case "csv": return (await import("./sheets")).csv(doc);
  }
}

export async function createFile(ctx: ToolCtx, doc: DocumentSpec, format: Format): Promise<FileCard> {
  const { db, scope, signal } = ctx;
  if (!can(scope.role, "assistant.use")) throw new AuthzError();
  signal?.throwIfAborted();
  const branchId = await assertAiSwitches(db, scope, "assistant");
  const revision = await authRevision(db, scope.userId);
  const branches = (await aiScope(db, scope, "assistant")).branchIds;
  let student: string | undefined;
  if (scope.role === "student" || scope.role === "parent") {
    const child = await viewerContext(db, { id: scope.userId, role: scope.role }, ctx.child);
    if (!child || !branches.includes(child.branchId)) throw new AuthzError();
    student = child.studentId;
  }
  const { bytes, parts } = await render(doc, format);
  if (bytes.length > 3 * MiB) throw new UserError("This file exceeds 3 MB. Choose fewer records.");
  signal?.throwIfAborted();
  const id = randomUUID(), href = "/api/assistant/files/" + id;
  const title = doc.title.replace(/[^\p{L}\p{M}\p{N} _()-]+/gu, " ").replace(/\s+/g, " ").trim();
  const name = (Array.from(title).slice(0, 80).join("").trim() || "Report") + "." + format;
  const data = { name, format, size: bytes.length, base64: bytes.toString("base64"), revision, branches, student };
  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gc-assistant-exports'))`);
    const exports = and(eq(agentWork.kind, kind), sql`ref like 'export:%'`);
    await tx.delete(agentWork).where(and(exports, lt(agentWork.createdAt, expiry())));
    const [used] = await tx.select({
      mine: sql<number>`coalesce(sum((data->>'size')::int) filter (where user_id = ${scope.userId}),0)::int`,
      total: sql<number>`coalesce(sum((data->>'size')::int),0)::int`,
    }).from(agentWork).where(exports);
    if (used.mine + bytes.length > 25 * MiB || used.total + bytes.length > 50 * MiB)
      throw new UserError("File storage is full. Clear old chats or try again after older files expire.");
    await tx.insert(agentWork).values({ id, branchId, userId: scope.userId, kind, ref: "export:" + id, data });
  });
  return { type: "file", format, name, title: doc.title, href, bytes: bytes.length, parts,
    ...(format === "pdf" ? { previewHref: href + "?view=1" } : {}) };
}
