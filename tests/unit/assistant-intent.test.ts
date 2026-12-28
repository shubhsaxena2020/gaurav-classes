import { expect, it } from "vitest";
import { systemPrompt, turnTools } from "@/server/ai/agent/loop";

it("gives each planner role-specific instructions and tools", () => {
  const prompt = (role: string) => systemPrompt(role, "Demo", "Main", new Date());
  expect(prompt("teacher")).toContain("Fees are kept by the office");
  expect(turnTools("teacher").map(t => t.name)).not.toContain("record_fee");
  expect(prompt("student")).toContain("learn/tests");
  expect(prompt("branch_admin")).toContain("record_fee");
  expect(turnTools("branch_admin").map(t => t.name)).toEqual(expect.arrayContaining(["record_fee", "add_student"]));
});
