import { measureGaps } from "./ai-measure";
import { expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/db";
import { attendanceSheets, batches } from "@/db/schema";
import { todayIST } from "@/lib/money";
import { WorkResults } from "@/server/ai/agent/work";
import { attendance } from "@/server/ai/agent/datasets/learning";
import { querySchema } from "@/server/ai/agent/datasets/query";
import { DEMO_IDS as ids } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { chatLlmFromEnv } from "@/server/ai/agent/llm";
import { toDate, toolDefs, toolsFor } from "@/server/ai/agent/tools";
import { preferencePrompt, updatePreference } from "@/server/ai/agent/preferences";
import "@/server/ai/agent/data";

// Opt-in model evaluation. Only synthetic names and the tool descriptions reach the provider.
it.runIf(process.env.GC_PREFERENCES_LIVE === "1")(
  "recalls saved wishes and resolves the nickname on a fresh model call",
  async () => {
    const gaps = measureGaps();
    try {
    const db = await createTestDb("multi"),
      scope = makeScope((await loadAuthedUser(db, ids.owner))!);
    await db.update(batches).set({ name: "Police Evening" }).where(eq(batches.id, ids.batchGnMaths10));
    await db
      .insert(attendanceSheets)
      .values(
        [ids.batchGnMaths10, ids.batchGnScience12].map((batchId) => ({
          batchId,
          branchId: ids.geeta,
          sheetDate: todayIST(),
          rosterSize: batchId === ids.batchGnMaths10 ? 3 : 1,
        })),
      )
      .onConflictDoNothing();
    for (const fact of ["Call the Police Evening batch P1", "Reports go to me as PDF"]) await updatePreference(db, scope, fact, false);
    const system =
      "You are the coaching centre assistant. Use tools to read records or recall saved preferences. Use the simplest query and omit optional fields unless requested. Today is " +
      todayIST() +
      "." +
      (await preferencePrompt(db, scope.userId));
    const model = await chatLlmFromEnv();
    if (!model || model.name === "scripted") throw Error("No live model");
    const tools = toolsFor(scope.role).filter((t) => ["query_data", "recall_preferences", "remember", "forget", "person_report"].includes(t.name));
    for (const [content, expected] of [
      ["What do you remember about me?", "recall_preferences"],
      ["Show attendance of P1", "query_data"],
    ]) {
      const result = await model.chat(
        [
          { role: "system", content: system },
          { role: "user", content },
        ],
        { tools: toolDefs(tools), timeoutMs: 25000, maxTokens: 700 },
      );
      const call = result.toolCalls[0]?.function;
      console.log(model.model, content, call?.name, call?.arguments);
      expect(call?.name).toBe(expected);
      if (!call) throw Error("No tool call");
      const tool = tools.find((t) => t.name === expected)!;
      const args = tool.schema.parse(JSON.parse(call.arguments));
      const results = new WorkResults();
      const answer = await tool.prepare({ db, scope, now: new Date(), ip: "", userText: content, results }, args);
      if (answer.kind !== "answer") throw Error("No answer");
      if (expected === "recall_preferences") expect(JSON.stringify(answer.model)).toContain("PDF");
      else {
        expect(JSON.stringify(args)).toMatch(/police|P1/i);
        expect(JSON.stringify(args)).toMatch(/attendance/);
        const ref = results.all()[0];
        expect(JSON.stringify(ref.source.args)).toContain("Police Evening");
        expect(ref.rows.length).toBeGreaterThan(0);
        expect(ref.rows.every((r) => r.batch == null || r.batch === "Police Evening")).toBe(true);
        const { from, to } = querySchema.parse(args);
        const expectedDays = await attendance(
          { db, scope, now: new Date(), ip: "" },
          { batchIds: [ids.batchGnMaths10], from: from ? toDate(from, new Date()) : to ? undefined : todayIST().slice(0,8)+"01", to: to ? toDate(to, new Date()) : from ? undefined : todayIST() },
          undefined,
          true,
        );
        expect((answer.model as { totals: { classes: number } }).totals.classes).toBe(expectedDays.reduce((n, r) => n + r.classes, 0));
      }
    }
    } finally { console.log(gaps.stop()); }
  },
  100000,
);
