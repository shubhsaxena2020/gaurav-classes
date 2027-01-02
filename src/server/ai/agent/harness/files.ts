import { z } from "zod";
import { UserError } from "@/lib/errors";
import { parseAttachment } from "../files";
import { saveInspectedFile } from "../documents/store";
import type { FileCard } from "../events";
import type { ToolCtx } from "../tools";
import { internalId } from "../work";
import type { Capability } from "./mcp";

const cell = z.union([z.string().max(3000), z.number(), z.null()]);
const input = z.strictObject({
  title: z.string().trim().min(1).max(100), format: z.enum(["pdf", "docx", "xlsx", "pptx"]),
  rows: z.array(z.array(cell).min(1).max(30)).max(1000).optional(),
  ref: z.string().optional(),
});
const inspection = z.object({ base64: z.string().max(4194304), preview: z.string().min(1).max(2400), parts: z.number().int().positive() });
const deliver = z.strictObject({ draft: z.string() });

export function files(ctx: ToolCtx, publish: (card: FileCard) => void): Capability[] {
  const drafts = new Map<string, { title: string; format: z.infer<typeof input>["format"]; bytes: Buffer; parts: number }>();
  return [{
    name: "make_file", description: "Create and reopen a draft. Supply rows (one paragraph or spreadsheet row each, first row headers) or a query ref to use ALL its rows. Review the extracted preview before deliver_file.",
    inputSchema: z.toJSONSchema(input),
    async call(args, render) {
      if (drafts.size >= 4) throw new UserError("Review the existing drafts first.");
      const { ref, rows, format, title } = input.parse(args);
      const result = ref ? ctx.results?.get(ref) : undefined;
      if (ref && !result) throw new UserError("Read that dataset again for a fresh ref.");
      const fields = result?.columns.filter(c => !internalId(c)) ?? [];
      const data = result ? [fields.map(c => c.label), ...result.rows.map(row => fields.map(c => row[c.key]))] : rows;
      if (!data?.length || data.length > 2000 || JSON.stringify(data).length > 150000)
        throw new UserError("Supply 1 to 2,000 rows, up to 150,000 characters.");
      const checked = inspection.parse(await render({ title, format, rows: data }));
      const bytes = Buffer.from(checked.base64, "base64");
      const parsed = await parseAttachment(new File([new Uint8Array(bytes)], "report." + format));
      if (parsed.kind !== format || !parsed.text.trim()) throw new UserError("Could not verify the download.");
      const draft = crypto.randomUUID();
      drafts.set(draft, { title, format, bytes, parts: checked.parts });
      return { draft, format, parts: checked.parts, rows: data.length, preview: checked.preview };
    },
  }, {
    name: "deliver_file", description: "Release an inspected draft by its exact returned ID. The app provides a private download card.",
    inputSchema: z.toJSONSchema(deliver),
    async call(args) {
      const { draft } = deliver.parse(args);
      const file = drafts.get(draft);
      if (!file) throw new UserError("Choose an inspected draft.");
      drafts.delete(draft);
      const card = await saveInspectedFile(ctx, file.title, file.format, file);
      publish(card);
      return { delivered: card.name, bytes: card.bytes };
    },
  }];
}
