import { and, desc, eq, gt, gte, like, lt, sql } from "drizzle-orm";
import { agentWork } from "@/db/schema";
import { UserError } from "@/lib/errors";
import type { ToolCtx } from "../tools";
import type { FileCard } from "../events";
import { download, expiry, kind } from "./download";
import { formats } from "./spec";

export async function findFiles(ctx: ToolCtx, title: string, from?: string, to?: string, id?: string) {
  const found: FileCard[] = [];
  const rows = await ctx.db.select({ id: agentWork.id, created: agentWork.createdAt, name: sql<string>`data->>'name'`,
    size: sql<number>`(data->>'size')::int`, format: sql<string>`data->>'format'` })
    .from(agentWork).where(and(eq(agentWork.kind, kind), eq(agentWork.userId, ctx.scope.userId),
      id ? eq(agentWork.id, id) : undefined, like(agentWork.ref, "export:%"), gt(agentWork.createdAt, expiry()), from ? gte(agentWork.createdAt, new Date(from + "T00:00:00+05:30")) : undefined,
      to ? lt(agentWork.createdAt, new Date(+new Date(to + "T00:00:00+05:30") + 86400000)) : undefined)).orderBy(desc(agentWork.createdAt));
  const words = title.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  for (const row of rows) {
    if (!id && (!words.length || !words.every(word => row.name.toLowerCase().includes(word)))) continue;
    const format = formats.safeParse(row.format);
    if (!format.success || !await download(ctx.db, ctx.scope, row.id, false)) continue;
    const href = "/api/assistant/files/" + row.id;
    const date = row.created.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
    found.push({ type: "file", format: format.data, href, bytes: row.size, name: row.name, title: row.name + " · " + date,
      ...(format.data === "pdf" ? { previewHref: href + "?view=1" } : {}) });
    if (found.length === 5) break;
  }
  if (found.length) return found;
  throw new UserError("No available download matched that name and date. Check the title or choose another day.");
}
