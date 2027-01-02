import { beforeAll, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS as ids } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { runTurn } from "@/server/ai/agent/loop";
import { toolByName } from "@/server/ai/agent/tools";
import { download } from "@/server/ai/agent/documents/download";
import { readBack } from "@/server/ai/agent/documents/verify";
import { withoutCheckClaims } from "@/server/ai/agent/claims";
import { WorkResults } from "@/server/ai/agent/work";
import type { ChatLlm, ChatResult } from "@/server/ai/agent/llm";
import type { FileCard } from "@/server/ai/agent/events";

let db: DB, owner: ReturnType<typeof makeScope>, teacher: ReturnType<typeof makeScope>, batch: string;
beforeAll(async () => {
  db = await createTestDb("multi");
  owner = makeScope((await loadAuthedUser(db, ids.owner))!);
  teacher = makeScope((await loadAuthedUser(db, ids.teacherMath))!);
  for (const feature of ["assistant", "test_generator"] as const) for (const b of [ids.geeta, ids.kalyanpur, ids.kakadeo]) await setSwitch(db, owner, b, feature, true);
  const [link] = await db.select().from(s.batchTeachers).where(eq(s.batchTeachers.teacherId, ids.teacherMath));
  batch = (await db.select().from(s.batches).where(eq(s.batches.id, link.batchId)))[0].name;
}, 120_000);

const words = async (card: FileCard) => {
  const bytes = await (await download(db, owner, card.href.split("/").pop()!, false))!.arrayBuffer();
  return (await readBack(new Uint8Array(bytes), "docx")).sections.map(x => x.heading + " " + x.text).join("\n");
};
const exercise = { format: "docx", title: "Percent practice", blocks: [{ type: "exercise", separate_key: true, items: [
  { question: "A shirt of ₹800 is sold at 25% off. Find the price.", answer: "₹600" },
  { question: "40 is what percent of 160?", answer: "30%" },
] }] };

it("makes the answer key a file of its own, after solving every question again without it", async () => {
  const asked: string[] = [], checks: string[] = [];
  const ctx = { db, scope: owner, ip: "", now: new Date(), results: new WorkResults(), userText: "Practice sheet with a separate answer key", resolved: new Set<string>(), checks,
    solve: async (_: string, user: string) => { asked.push(user); return '[{"id":1,"answer":"₹600"},{"id":2,"answer":"25%"}]'; } };
  const tool = toolByName("make_file")!, make = () => tool.prepare(ctx as never, tool.schema.parse(exercise));
  await expect(make()).rejects.toThrow(/Solving again without your key.*question 2 \(got 25%/);
  const made = await make() as { card: FileCard & { answerKey?: FileCard } };
  expect(asked[0]).not.toContain("600");
  expect(asked[0]).not.toContain("30%");
  const paper = await words(made.card), key = await words(made.card.answerKey!);
  expect(paper).toContain("40 is what percent of 160?");
  expect(paper).not.toContain("600");
  expect(key).toContain("600");
  expect(key).toContain("please check: solving it again gave 25%");
  expect(checks.join(" ")).toMatch(/please check|differ/i);
}, 120_000);

it("makes a separate answer key file for a drafted paper when one is asked for", async () => {
  let written = 0;
  const llm: ChatLlm = { name: "demo", model: "demo", async chat(messages) {
    const system = String(messages[0].content), last = String(messages.at(-1)!.content);
    if (system.startsWith("TASK:GENERATE")) return { toolCalls: [], content: JSON.stringify(["mango", "river", "ledger"].map(w => { const i = written++;
      return { type: "mcq_single", body: `How many letters are in ${w} number ${i}?`, options: ["five", "six", "seven", "eight"], answer: 0, explanation: "Count them.", topic: "Counting", difficulty: "easy", difficulty_reason: "One step." }; })) };
    const solving = JSON.parse(last.slice(last.indexOf("["), last.lastIndexOf("]") + 1)) as { id: string }[];
    return { toolCalls: [], content: JSON.stringify(solving.map(q => ({ id: q.id, choice: 0, value: null, ambiguous: false, multiple_correct: false, working: "Counted again." }))) };
  } };
  const cards: FileCard[] = [];
  const tool = toolByName("create_paper")!;
  await tool.prepare({ db, scope: teacher, ip: "", now: new Date(), llm, emit: e => { if (e.type === "card" && (e.card as FileCard).type === "file") cards.push(e.card as FileCard); } },
    tool.schema.parse({ batch, count: 3, answer_key_file: true }));
  expect(cards.map(c => c.title)).toEqual([expect.stringContaining("Answer key")]);
}, 120_000);

it("drops only the model's own claim that it checked or corrected", () => {
  expect(withoutCheckClaims("The paper is ready. I have double-checked every answer in the key. It has ten questions.")).toBe("The paper is ready. It has ten questions.");
  expect(withoutCheckClaims("Here is the sheet. No corrections were needed in the answers.")).toBe("Here is the sheet.");
  expect(withoutCheckClaims("Check the answers with your teacher. I fixed a date for Monday.")).toBe("Check the answers with your teacher. I fixed a date for Monday.");
});

it("never lets that claim reach the person beside a file", async () => {
  const replies: ChatResult[] = [
    { content: null, toolCalls: [{ id: "c1", type: "function", function: { name: "make_file", arguments: JSON.stringify(exercise) } }] },
    { content: "The sheet is ready. I checked all the answers and found no errors.", toolCalls: [] },
  ];
  let n = 0;
  const llm: ChatLlm = { name: "scripted", model: "scripted", async chat(messages) {
    if (String(messages[0].content).startsWith("TASK:SOLVEPRACTICE")) return { content: '[{"id":1,"answer":"₹600"},{"id":2,"answer":"30%"}]', toolCalls: [] };
    if (String(messages[0].content).startsWith("TASK:") || String(messages.at(-1)!.content).startsWith("ORDER:")) return { content: "{}", toolCalls: [] };
    return replies[Math.min(n++, 1)];
  } };
  const result = await runTurn({ db, scope: owner, ip: "", llm }, "Practice sheet with a separate answer key");
  expect(result.text).toContain("The sheet is ready.");
  expect(result.text).not.toMatch(/no errors|I checked/);
  expect(result.cards.find(c => c.type === "file")).toMatchObject({ answerKey: { name: expect.stringContaining("Answer key") } });
}, 120_000);
