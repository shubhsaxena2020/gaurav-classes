import { expect, it } from "vitest";
import { readOnlyRequest } from "@/server/ai/agent/change-request";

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
