import { z } from "zod";
import { defineTool, registerTool } from "../tools";
import { specification } from "./author";
import { start } from "./store";
import { schedule } from "./worker";

const edit = z
  .object({
    chapter: z.number().int().positive().optional(),
    instruction: z
      .string()
      .trim()
      .min(2)
      .max(400)
      .optional()
      .describe("Rewrite only this chapter. Omit for a cover change or extra questions."),
    add: z.number().int().min(1).max(50).optional(),
    colour: specification.shape.colour,
  })
  .refine((e) => e.instruction || e.colour || e.add);

registerTool(
  defineTool({
    name: "start_project",
    kind: "draft",
    perm: "assistant.use",
    description:
      "Start a background original book, ebook, workbook, mock test with separate solutions, long report or study notes. Prefer for multi-page teaching packs and checked original mathematics. In the brief name the chapters wanted, who the readers are and the exam level. Give the pages and the number of questions exactly as asked; leave questions out when no number was given. Supply project with topic, style and requirements only, no personal data, centre figures, official exam claims or attachments. For a change to the last completed project in this chat pass edit alone. Colour is a hex code. Never claim a file is ready. The card reports progress.",
    schema: z.object({ project: specification.optional(), edit: edit.optional() }),
    async prepare(ctx, args) {
      if (!!args.project === !!args.edit) return { kind: "error", message: "Provide a project or an edit." };
      const job = await start(ctx, args.project ?? { edit: args.edit! });
      schedule(ctx.db, job.id);
      return {
        kind: "answer",
        card: { type: "project", id: job.id },
        model: { status: "started", instruction: "Work is running in the background. No file is ready yet." },
        summary: "Your project has started. You can keep chatting while it runs.",
      };
    },
  }),
);
