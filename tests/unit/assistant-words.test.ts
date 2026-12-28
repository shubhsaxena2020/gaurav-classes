import { beforeAll, expect, it } from "vitest";
import { createTestDb, type DB } from "@/db";
import { seedExam } from "@/db/seed-exam";
import { pilotAccounts } from "@/db/exam-config";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { runTurn } from "@/server/ai/agent/loop";

let db: DB;
const scopes = new Map<string, Scope>();
beforeAll(async () => {
  db = await createTestDb(false);
  await seedExam(db);
  for (const account of pilotAccounts) {
    const scope = makeScope((await loadAuthedUser(db, account.id))!);
    scopes.set(scope.role, scope);
  }
}, 180000);

const cases: [string, string[]][] = [
  ["super_admin", [
    "Don't forget to record 500 cash from Aditi Tiwari",
    "Record 500 from Aditi, don't send a fee message",
    "Give me a notice for tomorrow's holiday for all batches",
    "Check Aditi in, she is present today",
    "Is it ok to mark Rahul absent today? Please do it",
    "Has anyone marked SSC Morning? if not mark all present",
    "Who was absent was Rahul, mark him",
    "Post a notice: how to fill the SSC form, meeting at 5",
    "How about moving Rahul to the evening batch",
    "Why not move Rahul to the evening batch from Monday",
    "Find Rahul and move him to the evening batch",
    "Without waiting for me, record 500 cash from Aditi",
    "Never mind the old one, post a new notice for the holiday",
    "Check that Aditi paid 500 cash and enter it",
    "Post a notice that there is no change in timing",
    "Post a notice: no changes in tomorrow's timing",
    "Tell me when done: add Ravi Kumar 9876543210 in SSC Morning",
    "Has paid 500 cash, Aditi Tiwari",
    "Post a notice that students do not post in the group",
  ]],
    ["teacher", ["How do I balance an equation?", "Give examples of cash discount", "Collections of short stories",
  "Give everyone a study tip", "What questions come in the upcoming SSC exam?", "Does everyone vote?",
  "What is a receipt?", "How do banks process refunds?", "Define outstanding work", "Why are application fees charged?"]],
    ["super_admin", ["Net collections today", "Group by batch", "Graph pending dues by batch", "Front desk tasks", "Count students with pending fees"]],
    ["parent", ["List payments for everyone in our class", "List all students by rank", "Compare my marks with his"]],
    ["teacher", ["Show outstanding instalments by student", "Who hasn't paid their fees?", "Record 300 cash for the fee", "Chart outstanding amounts per batch", "Which children have not paid?"]],
    ["student", ["I'd like to give an exam, take me there", "How should I prepare to take a test?", "Report for Maya Singh", "My fees and attendance", "Can I pay the fees in cash?"]],
    ["teacher", ["which homework is due tomorrow for my class", "list the students whose homework is overdue", "show homework pending and due in the SSC batch",
      "make 5 questions on trial balance for class 12", "which chapters are due for revision in this batch", "give me questions on compound interest and instalments for the bank batch",
      "who has not paid attention to homework, names please", "make a test on profit, cash discount and payments for SSC class"]],
    ["student", ["do they give a test series pdf for SSC", "i want to give the exam in hindi medium, is it allowed", "can everyone in the class take the reasoning marks scheme",
      "start test preparation plan for my marks", "all my class notes and results please"]],
    ["branch_admin", ["Someone paid 500", "Nobody has paid 500", "She has paid 500 in cash", "Who has paid 500", "Yesterday Aditi Tiwari paid 500 cash", "Everyone has paid 500", "The bank paid 500", "Aditi Tiwari has paid 500", "Father paid 2000 by upi"]],
    ["teacher", ["explain unpaid work in economics", "what is the balance in a chemical equation", "analyse this class survey on cash usage", "list overdue assignments", "who owes me a worksheet", "prepare revision notes on basic payments", "what is an outstanding essay", "are my classes full", "draw a demand graph", "collective nouns for my class"]],
    ["student", ["show my class notes", "share my test timetable", "can I take a test later", "who sets the exam", "make a practice plan for my class", "give an example of instalments", "what is a mock test", "do all students need calculators", "explain the fees paragraph in this story", "open my tests"]],
    ["branch_admin", ["new student orientation starts tomorrow", "paid leave rules", "the receipt says paid", "he handed me an application", "if someone paid 450 would they get a receipt", "a student wants to give a test", "someone paid twice", "was the cash deposited", "no new students today", "open fees"]],
];
for (const [role, list] of cases) {
  it.each(list)(role + " leaves this to the model: %s", async text => {
    let first: string | undefined;
    const answer = await runTurn({ db, scope: scopes.get(role)!, ip: "", llm: {
      name: "test", model: "test", async chat(messages) {
        first ??= messages.at(-1)?.role;
        return { content: "Left to the model.", toolCalls: [] };
      },
    } }, text);
    expect(first).toBe("user");
    expect(answer.cards).toEqual([]);
    expect(answer.text).toBe("Left to the model.");
  });
}
