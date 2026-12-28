import { and, desc, eq, gt, gte, like, lt, sql } from "drizzle-orm";
import { agentWork } from "@/db/schema";
import { UserError } from "@/lib/errors";
import type { ToolCtx } from "../tools";
import type { FileCard } from "../events";
import { download, expiry, kind } from "./download";
import { formats } from "./spec";

export async function findFile(ctx: ToolCtx, title: string, date: string): Promise<FileCard> {
  const from = new Date(date + "T00:00:00+05:30");
  const rows = await ctx.db.select({ id: agentWork.id, name: sql<string>`data->>'name'`,
    size: sql<number>`(data->>'size')::int`, format: sql<string>`data->>'format'` })
    .from(agentWork).where(and(eq(agentWork.kind, kind), eq(agentWork.userId, ctx.scope.userId),
      like(agentWork.ref, "export:%"), gt(agentWork.createdAt, expiry()), gte(agentWork.createdAt, from),
      lt(agentWork.createdAt, new Date(from.getTime() + 86400000)))).orderBy(desc(agentWork.createdAt));
  const words = title.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  for (const row of rows) {
    if (!words.length || !words.every(word => row.name.toLowerCase().includes(word))) continue;
    const format = formats.safeParse(row.format);
    if (!format.success || !await download(ctx.db, ctx.scope, row.id, false)) continue;
    const href = "/api/assistant/files/" + row.id;
    return { type: "file", format: format.data, href, bytes: row.size, name: row.name, title: row.name + " · " + date,
      ...(format.data === "pdf" ? { previewHref: href + "?view=1" } : {}) };
  }
  throw new UserError("No available download matched that name and date. Check the title or choose another day.");
}
