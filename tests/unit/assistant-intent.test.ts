import { expect, it } from "vitest";
import { readOnlyRequest, restrictedRequest } from "@/server/ai/agent/intent";
import { directReads } from "@/server/ai/agent/direct";

it("leaves questions to permitted tools and resolves only page navigation", () => {
  expect(restrictedRequest("teacher", "Prepare a worksheet with questions on fees", false)).toBeUndefined();
  expect(restrictedRequest("student", "Compare my marks with his", true)).toContain("your own");
  expect(restrictedRequest("parent", "List all students by rank", false)).toContain("linked child");
  expect(directReads("Open my tests", "student")[0].function.arguments).toContain("learn/tests");
  for (const question of ["Report for Maya Singh", "My fees and attendance", "Can I pay the fees in cash?"])
    expect(directReads(question, "student")).toEqual([]);
});

for (const action of ["edit the address", "remove that entry", "approve the admission", "reject this application",
  "refund her fee", "deactivate this account", "reschedule the class", "assign a teacher", "close the enquiry"]) {
  it("recognises ten ways of asking to " + action, () => {
    for (const sentence of [
      "Please " + action, "Could you " + action + " today?", "Find Riya and " + action,
      "Check the details, then " + action, "Show me the record. Now " + action,
      "I need to " + action, "Can you also " + action + "?", "Look up her details and please " + action,
      "List the matches first, " + action + " next.", "For our morning batch, kindly " + action,
    ]) expect(readOnlyRequest(sentence), sentence).toBe(false);
    for (const sentence of ["How do I ", "Who can ", "Check the records but don't ", "Show how to ", "Can I "])
      expect(readOnlyRequest(sentence + action), sentence).toBe(true);
  });
}

it.each(["List notices and fees", "Please show the refund status", "When did you post this?", "Find the student record",
  "Tell me about the change", "Which schedule applies?", "Who can edit this?", "How much is the refund?",
  "List all changes without close dates", "Please check the account and do not deactivate it"])("keeps %s read-only", text => {
  expect(readOnlyRequest(text)).toBe(true);
});
