import type { NextRequest } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { getDb, type DB } from "@/db";
import { batches, chapters, contentItems } from "@/db/schema";
import { AuthzError, toActionError, UserError } from "@/lib/action";
import { requirePerm, scopeOf } from "@/lib/auth";
import { parseIstLocal } from "@/lib/money";
import { limitUser } from "@/lib/rate-limit";
import { clientIpOf, field } from "@/lib/request-route";
import { sameOrigin } from "@/lib/same-origin";
import { isUuid, workableBatch } from "@/server/access";
import { addChapter, addItem, editMaterial, MAX_PDF_BYTES, parseYoutubeId, removeChapter, removeItem, setItemPublication } from "@/server/content";

// One request per file so a lost connection can be retried independently.
export async function POST(req: NextRequest) {
  try {
    if (!sameOrigin(req)) throw new AuthzError();
    const user = await requirePerm("content.manage");
    const scope = scopeOf(user);
    const ip = clientIpOf(req);
    if (Number(req.headers.get("content-length")) > MAX_PDF_BYTES + 65536) throw new UserError("Choose a file up to 3 MB.");
    const fd = await req.formData();
    const read = (name: string) => field(fd, name).trim();
    const id = read("id"), action = read("action");
    const upload = fd.get("file");
    if (upload instanceof File) {
      limitUser("uploads", user.id, "uploads");
      if (upload.size > MAX_PDF_BYTES) throw new UserError("Choose a file up to 3 MB.");
    }
    const file = upload instanceof File ? { bytes: Buffer.from(await upload.arrayBuffer()), name: upload.name } : undefined;
    const result = await (await getDb()).transaction(async raw => {
      const tx = raw as unknown as DB;
      const title = read("title"), source = read("source");
      if (action === "add") {
        const batch = await workableBatch(tx, scope, read("batchId"));
        if (!batch || !isUuid(id)) throw new AuthzError();
        // Serialise retries and inline chapter creation, including simultaneous requests from two tabs.
        await tx.select({ id: batches.id }).from(batches).where(eq(batches.id, batch.id)).for("update");
        const [prior] = await tx.select().from(contentItems).where(eq(contentItems.id, id));
        if (prior) {
          if (prior.createdBy !== user.id || prior.batchId !== batch.id || prior.deletedAt) throw new AuthzError();
          return { id, chapterId: prior.chapterId };
        }
        let chapterId = read("chapterId");
        if (!chapterId) {
          const name = read("chapter"), subject = read("subject");
          const [existing] = await tx.select().from(chapters).where(and(eq(chapters.batchId, batch.id), eq(chapters.title, name), eq(chapters.subject, subject), isNull(chapters.deletedAt)));
          chapterId = (existing ?? await addChapter(tx, scope, batch.id, name, ip, subject)).id;
        }
        await addItem(tx, scope, batch.id, { id, chapterId, title, source, file,
          type: file ? "notes" : parseYoutubeId(source) ? "video" : "link",
          lang: read("lang") === "hi" ? "hi" : "en", allowDownload: read("download") === "yes",
          publish: read("share") === "yes" ? "now" : "draft" }, ip);
        return { id, chapterId };
      }
      if (action === "removeChapter") {
        if (!isUuid(id)) throw new AuthzError();
        const [used] = await tx.select({ id: contentItems.id }).from(contentItems).where(and(eq(contentItems.chapterId, id), isNull(contentItems.deletedAt))).limit(1);
        if (used) throw new UserError("Move the material to another chapter first.");
        await removeChapter(tx, scope, id, ip);
      } else if (action === "remove") await removeItem(tx, scope, id, ip);
      else if (action === "rename") await editMaterial(tx, scope, id, { kind: action, title }, ip);
      else if (action === "move") await editMaterial(tx, scope, id, { kind: action, chapterId: read("chapterId") }, ip);
      else if (action === "replace") await editMaterial(tx, scope, id, { kind: action, file }, ip);
      else if (action === "restore") await editMaterial(tx, scope, id, { kind: action }, ip);
      else if (action === "now" || action === "draft" || action === "schedule") {
        await setItemPublication(tx, scope, id, { mode: action, at: parseIstLocal(read("at")) }, ip);
      } else throw new UserError("Choose an action.");
      return { id };
    });
    return Response.json(result);
  } catch (e) {
    return Response.json(toActionError(e), { status: e instanceof AuthzError ? 403 : 400 });
  }
}
