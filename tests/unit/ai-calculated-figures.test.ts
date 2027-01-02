import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { checkNumbers } from "@/server/ai/agent/answer";
import { clearHistory, runTurn } from "@/server/ai/agent/loop";
import type { ChatLlm, ChatResult } from "@/server/ai/agent/llm";
import { defineTool, registerTool } from "@/server/ai/agent/tools";

let db: DB, scope: Scope;
const say = (content: string): ChatResult => ({ content, toolCalls: [] });
const use = (...calls: [string, object?][]): ChatResult => ({ content: null, toolCalls: calls.map(([name, args = {}], i) =>
  ({ id: name + i, type: "function" as const, function: { name, arguments: JSON.stringify(args) } })) });
const turn = (question: string, ...steps: ChatResult[]) => {
  const llm: ChatLlm = { name: "test", model: "test", chat: vi.fn(async () => steps.shift()!) };
  return runTurn({ db, scope, ip: "", llm }, question);
};

beforeAll(async () => {
  db = await createTestDb("multi");
  scope = makeScope((await loadAuthedUser(db, DEMO_IDS.adminGeeta))!);
  await setSwitch(db, makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!), DEMO_IDS.geeta, "assistant", true);
  registerTool(defineTool({
    name: "sample_fees", description: "fees", kind: "read", perm: "fees.view", schema: z.object({}),
    async prepare(c) {
      const rows = [{ student: "Aditi Tiwari", fee: 12000, balance: 7000 }];
      c.results!.add({ title: "Fees", basis: "Today", asOf: "", rows, source: { tool: "query_data", args: {} },
        columns: [{ key: "student", label: "Student", type: "text" }, { key: "fee", label: "Course fee", type: "rupees" }, { key: "balance", label: "Balance", type: "rupees" }] });
      return { kind: "answer", model: { rows } };
    },
  }));
});
beforeEach(() => clearHistory(db, scope.userId));

it.each([
  ["Split the unpaid amount evenly over four weeks", "The balance is ₹7,000.\nSet aside ₹1,750 each week.", ["divide", 7000, 4], "₹1,750"],
  ["What percentage of the fee is unpaid?", "The fee is ₹12,000 and the balance ₹7,000.\nUnpaid share: 58.3%.", ["share", 7000, 12000], "58.3%"],
  ["Would three instalments of 2200 clear it?", "The balance is ₹7,000.\nThree instalments come to ₹6,600.", ["product", 2200, 3], "₹6,600"],
] as const)("keeps the worked-out figure: %s", async (question, reply, [operation, ...values], figure) => {
  // Worked out in the head first, then confirmed with the calculator in the check.
  expect((await turn(question, use(["sample_fees"]), say(reply), use(["calculate", { operation, values }]))).text).toContain(figure);
  await clearHistory(db, scope.userId);
  // Worked out with the calculator straight away: no second look is needed.
  expect((await turn(question, use(["sample_fees"]), use(["calculate", { operation, values }]), say(reply))).text).toContain(figure);
});

it("carries one calculated step into the next", async () => {
  const { text } = await turn("Would three instalments of 2200 clear it?", use(["sample_fees"]),
    say("The balance is ₹7,000.\nThe shortfall is ₹400."),
    use(["calculate", { operation: "product", values: [2200, 3] }], ["calculate", { operation: "difference", values: [7000, 6600] }]));
  expect(text).toContain("₹400");
});

it("still drops a figure calculated from an amount nobody recorded or mentioned", async () => {
  const { text } = await turn("What is left?", use(["sample_fees"]), say("The balance is ₹7,000.\nThe other half is ₹4,321."),
    use(["calculate", { operation: "divide", values: [8642, 2] }]), say("The balance is ₹7,000."));
  expect(text).toContain("₹7,000");
  expect(text).not.toContain("4,321");
});

it("accepts a calculated figure only at the precision it was written with", () => {
  const table = { rows: [{ student: "Aditi", balance: 7000 }], columns: [
    { key: "student", label: "Student", type: "text" as const }, { key: "balance", label: "Balance", type: "rupees" as const }] };
  const check = (s: string) => checkNumbers(s, "", [table], "", [89.6551]).unknown;
  expect(check("Attendance would be 89.7%.")).toEqual([]);
  expect(check("Attendance would be 89.2%.")).toEqual(["89.2%"]);
});

it("checks the complete receipt label without counting its serial as an amount", () => {
  const evidence = 'Payment receipt GC-00279 for ₹1,000';
  const tables = [{ rows: [{ receipt: "GC-00279", received: 1000 }], columns: [
    { key: "receipt", label: "Receipt", type: "text" as const },
    { key: "received", label: "Received", type: "rupees" as const },
  ] }];
  const check = (s: string) => checkNumbers(s, evidence, tables).unknown;
  expect(check("Payment receipt GC-00279 for ₹1,000.")).toEqual([]);
  expect(check("Payment receipt GC-00001 for ₹1,000.")).toEqual(["GC-00001"]);
  expect(check("Payment receipt RC-00279 for ₹1,000.")).toEqual(["RC-00279"]);
  expect(check("Payment receipt GC-00279 for ₹279.")).toEqual(["₹279"]);
});
