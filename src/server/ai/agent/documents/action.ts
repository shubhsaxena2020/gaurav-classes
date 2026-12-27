"use server";

import { z } from "zod";
import { toActionError } from "@/lib/action";
import { aiScope, assertAiSwitches } from "../call";
import type { CardSource, FileCard } from "../events";
import { assistantContext } from "../request";
import "../loop";
import { reportDocument } from "./report";
import { createFile } from "./store";

export async function exportReportAction(source: CardSource, format: "pdf" | "xlsx" | "docx" | "pptx"): Promise<{ card: FileCard } | { error: string }> {
  try {
    const kind = z.enum(["pdf", "xlsx", "docx", "pptx"]).parse(format);
    const ctx = await assistantContext();
    const scope = await aiScope(ctx.db, ctx.scope, "assistant");
    await assertAiSwitches(ctx.db, scope, "assistant");
    const fresh = { ...ctx, scope, now: new Date() };
    return { card: await createFile(fresh, await reportDocument(fresh, source), kind) };
  } catch (e) {
    return { error: toActionError(e).error ?? "Could not export this report." };
  }
}
