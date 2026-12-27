"use server";

import { z } from "zod";
import { toActionError } from "@/lib/action";
import { aiScope, assertAiSwitches } from "../call";
import type { CardSource, FileCard } from "../events";
import { assistantContext } from "../request";
import { replay } from "./replay";
import { WorkResults } from "../work";
import { makeFile } from "../make-file";
import "../data";
import { reportDocument } from "./report";
import { createFile } from "./store";

async function context() {
  const ctx = await assistantContext();
  const scope = await aiScope(ctx.db, ctx.scope, "assistant");
  await assertAiSwitches(ctx.db, scope, "assistant");
  return { ...ctx, scope, now: new Date(), results: new WorkResults() };
}

export async function exportReportAction(source: CardSource, format: "pdf" | "xlsx" | "docx" | "pptx"): Promise<{ card: FileCard } | { error: string }> {
  try {
    const kind = z.enum(["pdf", "xlsx", "docx", "pptx"]).parse(format);
    const fresh = await context();
    const doc = await reportDocument(fresh, source);
    const recipe = source.tool === "person_report" ? {
      spec: { format: kind, title: doc.title, blocks: [{ type: "person_report" as const, ref: "R1" }] },
      sources: [{ ref: "R1", source: { tool: source.tool, args: { name: source.args.name, kind: source.args.kind, table: "Profile" } } }],
    } : undefined;
    return { card: await createFile(fresh, doc, kind, recipe) };
  } catch (e) {
    return { error: toActionError(e).error ?? "Could not export this report." };
  }
}

/** A saved plan contains read descriptors only. The browser cannot supply rows or pick an arbitrary tool. */
export async function remakeFileAction(id: string): Promise<{ card: FileCard } | { error: string }> {
  try {
    const ctx = await context();
    const saved = await replay(ctx, z.uuid().parse(id));
    return { card: await makeFile({ ...ctx, results: saved.results }, saved.spec, saved.userNumbers) };
  } catch (e) {
    return { error: toActionError(e).error ?? "Could not make this file again." };
  }
}
