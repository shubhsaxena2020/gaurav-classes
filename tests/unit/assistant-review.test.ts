import { expect, it } from "vitest";
import { checkedAnswer, checkNumbers, cleanLinks, recordQuestion, webAnswer } from "@/server/ai/agent/answer";
import { directReads } from "@/server/ai/agent/direct";
import { restrictedRequest, readOnlyRequest } from "@/server/ai/agent/intent";

it("sends staff queries, charts, totals and context back to the planner", () => {
  for (const question of ["Net collections today", "Group by batch", "Graph pending dues by batch", "Front desk tasks", "Count students with pending fees"])
    expect(directReads(question, "super_admin")).toEqual([]);
});
it.each(["How do I balance an equation?", "Give examples of cash discount", "Collections of short stories",
  "Give everyone a study tip", "What questions come in the upcoming SSC exam?", "Does everyone vote?",
  "What is a receipt?", "How do banks process refunds?", "Define outstanding work", "Why are application fees charged?"])("allows ordinary conversation about %s", text => {
  for (const role of ["teacher", "student", "parent"] as const) expect(restrictedRequest(role, text, false)).toBeUndefined();
});
it.each(["Riya paid 2,000 cash today, give me the receipt", "Get Riya into the evening batch and tell her mother",
  "Aman's fee came by UPI, show me the balance after it", "Shift the 5 pm class to 6, any clash?",
  "Tell everybody the library will close early", "New student has come, her name is Devi"])("allows confirmation for %s", s => expect(readOnlyRequest(s)).toBe(false));
it.each([["24 of 27", "88.9%"],["180 of 248", "72.6%"], ["68.8%", "68.75%"], ["612 held 81 absent", "531 attended"],
  ["Rs 431 and Rs 822", "₹1,253"], ["20, 70", "45%"]])("allows arithmetic from %s", (facts, answer) => {
  expect(checkNumbers(answer, facts).unknown).toEqual([]);
});
it("drops unsupported claims, orphan headings and table shells without echoing guesses", () => {
  expect(checkedAnswer("Two tests taken:\n\n| Test | Marks |\n|---|---|\n| Algebra | 77.8% |\n\nPaid ₹700.", "700")).toBe("Paid ₹700.");
  expect(checkedAnswer("Paid ₹90425.", "700")).not.toContain("90425");
});
it("keeps only verified page and download links", () => {
  const text = cleanLinks("[bogus](sandbox:/mnt/data/file.pdf) [calendar](/calendar) https://false.example/file", ["/calendar"]);
  expect(text).toBe("bogus [calendar](/calendar)");
});
it("requires a page for a public figure and keeps its link alongside it", () => {
  const pages = [{ url: "https://example.org/notice", text: "There are 3,421 vacancies." }];
  expect(webAnswer("3,421 vacancies.", pages)).toContain(pages[0].url);
  expect(webAnswer("3,424 vacancies.", pages)).not.toContain("3,424");
});
it.each(["Total collected here?", "How many students do we have?", "My attendance percentage?", "When is her fee due?"])("recognises ungrounded records in %s", s => expect(recordQuestion(s)).toBe(true));
