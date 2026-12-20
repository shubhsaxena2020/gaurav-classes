import { randomUUID } from "node:crypto";
import { z } from "zod";
import { resolveBatch } from "../agent/resolve";
import { assertAiSwitches } from "../agent/call";
import { registerTool, type ToolDefn } from "../agent/tools";
import { DIFFICULTY_MIX, generateTest, GenerateParams, MAX_QUESTIONS } from "./generate";
import { searchProviderFromEnv } from "./web";

const schema = z.object({
  batch: z.string().min(1).describe("The batch the test is for"),
  exam: z.string().optional().describe("Exam pattern to follow, for example SSC CGL Tier 1"),
  subject: z.string().optional().describe("Subject or topic area, for example Quantitative Aptitude"),
  count: z.number().int().min(1).max(MAX_QUESTIONS).optional().describe("Number of questions (default 20)"),
  difficulty: z.enum(["easy", "medium", "hard", "mixed"]).optional(),
  instructions: z.string().optional().describe("Free-text wishes, for example only trigonometry, tougher quant, like the 2024 paper"),
  durationMin: z.number().int().min(1).max(300).optional(),
  marks: z.number().positive().optional().describe("Marks per question"),
  negative: z.number().min(0).optional().describe("Negative marks per wrong answer"),
  useWeb: z.boolean().optional().describe("Also look for past papers online"),
});

const generateTestTool: ToolDefn = {
  name: "generate_test",
  description: "Generate a DRAFT test (never published) for a batch from the uploaded past papers, following the requested exam pattern and difficulty. Every question is independently checked and doubtful ones are flagged for a person.",
  perm: "tests.manage",
  kind: "write",
  schema: schema as unknown as z.ZodType,
  async prepare(ctx, raw) {
    const a = raw as z.infer<typeof schema>;
    const b = await resolveBatch(ctx.db, ctx.scope, a.batch, ctx.userText);
    if ("clarify" in b) return { kind: "clarify", question: b.question, options: b.options };
    if (!b.ok) return { kind: "error", message: b.error, stored: b.stored };
    // Prepared only where the assistant is switched on for the batch's own branch.
    await assertAiSwitches(ctx.db, ctx.scope, "assistant", { branchId: b.value.branchId });
    const params = { batchId: b.value.id, exam: a.exam ?? "", subject: a.subject ?? "", count: a.count ?? 20, difficulty: a.difficulty ?? "mixed", instructions: a.instructions ?? "", durationMin: a.durationMin, marks: a.marks ?? 1, negative: a.negative ?? 0, useWeb: a.useWeb ?? false, workId: randomUUID() };
    const parsed = GenerateParams.safeParse(params);
    if (!parsed.success) return { kind: "error", message: parsed.error.issues[0]?.message ?? "Those test settings are not valid." };
    const mix = DIFFICULTY_MIX[parsed.data.difficulty];
    return {
      kind: "preview",
      payload: { ...parsed.data, batchName: b.value.name, branchId: b.value.branchId },
      preview: {
        title: "Generate a draft test",
        lines: [
          { label: "Batch", value: b.value.name },
          { label: "Exam pattern", value: parsed.data.exam || "general" },
          { label: "Subject", value: parsed.data.subject || "all subjects of the course" },
          { label: "Questions", value: String(parsed.data.count) },
          { label: "Difficulty", value: `${parsed.data.difficulty} (${mix.easy}% easy, ${mix.medium}% medium, ${mix.hard}% hard)` },
          { label: "Marking", value: `${parsed.data.marks} per right answer, ${parsed.data.negative} cut per wrong answer` },
          { label: "Online search", value: parsed.data.useWeb ? "Yes: looks for past papers on the web and adds them to the branch's source library" : "No" },
          { label: "Duration", value: parsed.data.durationMin ? `${parsed.data.durationMin} min` : "default time" },
          ...(parsed.data.instructions ? [{ label: "Your instructions", value: parsed.data.instructions }] : []),
        ],
        warnings: ["This takes a minute or two. The test is created as a hidden draft; you review it before publishing."],
      },
    };
  },
  async execute(ctx, payload) {
    const { batchName, branchId, ...rest } = payload as Record<string, unknown>;
    void batchName;
    void branchId;
    const r = await generateTest({ db: ctx.db, scope: ctx.scope, ip: ctx.ip, now: ctx.now, llm: ctx.llm, search: searchProviderFromEnv(), fence: ctx.fence }, GenerateParams.parse(rest));
    return { message: `Draft test created with ${r.stats.accepted} questions; ${r.stats.flagged} flagged for review (${r.stats.flagRate}%). It is hidden until you publish it.`, link: { href: `/tests/generator/${r.testId}`, label: "Review the draft" } };
  },
};
registerTool(generateTestTool);
