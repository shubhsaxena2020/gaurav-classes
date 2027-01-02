"use server";

import { assistantContext } from "@/server/ai/agent/request";
import { download } from "@/server/ai/agent/documents/download";
import { office } from "@/server/ai/agent/attachment-office";

export async function previewDocument(id: string) {
  const { db, scope } = await assistantContext();
  const file = await download(db, scope, id, true);
  if (!file) return null;
  const bytes = Buffer.from(await file.arrayBuffer());
  if (file.headers.get("Content-Type")?.startsWith("text/csv")) return bytes.toString("utf8").slice(0, 24000);
  const { parts } = office(bytes, true);
  return parts.map(part => part.label + "\n" + part.text).join("\n\n").slice(0, 24000);
}
