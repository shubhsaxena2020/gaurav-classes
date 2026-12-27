import { expect, it } from "vitest";
import { readOnlyRequest, restrictedRequest } from "@/server/ai/agent/intent";
import { directReads } from "@/server/ai/agent/direct";

it("keeps account restrictions independent of presentation", () => {
  for (const text of ["Chart outstanding fees", "Which accounts have unpaid instalments?", "Export receipt numbers"])
    expect(restrictedRequest("teacher", text, false)).toContain("teacher account");
  expect(restrictedRequest("teacher", "Prepare a worksheet with questions on fees", false)).toBeUndefined();
  expect(restrictedRequest("student", "Compare my marks with his", true)).toContain("your own");
  expect(restrictedRequest("parent", "List all students by rank", false)).toContain("linked child");
});

it("keeps compound work and dated reports with the planner", () => {
  const read = (s: string) => directReads(s, "super_admin");
  expect(read("Report for Maya Singh")[0].function.name).toBe("person_report");
  expect(read("Report for Maya Singh last week")).toEqual([]);
  expect(read("Report for Maya Singh and export a PDF")).toEqual([]);
  expect(read("Net collections today and pending dues")).toHaveLength(2);
  const query = JSON.parse(read("Graph fees collected this month")[0].function.arguments);
  expect(query).toMatchObject({ dataset: "payments", group_by: ["date"], measures: [{ column: "net", fn: "sum" }] });
  const follow = directReads("Group by batch", "super_admin", undefined, new Date(), { tool: "query_data", args: query });
  expect(JSON.parse(follow[0].function.arguments)).toMatchObject({ from: query.from, to: query.to, group_by: ["batch"] });
  expect(read("Graph fees collected this month and send a notice")).toEqual([]);
  expect(read("Count students with pending fees")[0].function.arguments).toContain("count_distinct");
});

it("routes simple self-service reads but leaves complex requests to the planner", () => {
  const read = (s: string) => directReads(s, "student", "Learner");
  expect(read("Open my tests")[0].function.arguments).toContain("learn/tests");
  expect(read("My fees and attendance").map(c => JSON.parse(c.function.arguments).intent)).toEqual(["fees", "attendance"]);
  expect(read("Graph attendance by batch")).toEqual([]);
  expect(read("My attendance last month")).toEqual([]);
  expect(read("Can I pay the fees in cash?")).toEqual([]);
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
