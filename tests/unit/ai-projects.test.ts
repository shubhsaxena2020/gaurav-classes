import { beforeAll, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { bookProjects } from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { makeScope, type Scope } from "@/server/scope";
import { loadAuthedUser } from "@/server/auth-core";
import { setSwitch } from "@/server/ai/service";
import { runTurn, turnTools } from "@/server/ai/agent/loop";
import { advance, plan, repeated, shuffled, specification, stepsHold } from "@/server/ai/agent/projects/author";
import { allowed, control, defaults, owned, revise, start } from "@/server/ai/agent/projects/store";
import { toolByName } from "@/server/ai/agent/tools";
import { step } from "@/server/ai/agent/projects/worker";
import type { ChatLlm } from "@/server/ai/agent/llm";

vi.mock("next/server", async (real) => ({ ...(await real<typeof import("next/server")>()), after: vi.fn() }));
let db: DB, owner: Scope, teacher: Scope;
const ctx = () => ({ db, scope: owner, ip: "", now: new Date() });
const spec = specification.parse({ kind: "notes", brief: "Unit prices", pages: 4, questions: 1, chapters: 1 });
const outline = JSON.stringify({
  title: "Shop smarter",
  subtitle: "Unit prices for class 7",
  blurb: "Compare two deals at any shop.",
  motif: "numbers",
  terms: ["price"],
  style: "clear",
  chapters: [{ title: "Unit price", topics: ["Price of one item"] }],
});
const idea =
  "Meena buys 3 pens for ₹12 at a shop in Agra. To compare two deals, divide the full price by the number of items in the pack, so one pen costs 12 ÷ 3 = 4 rupees.";
const row = (level: number, body: string, correct: string, calc: string, steps: string[]) => [
  level,
  body,
  correct,
  "91",
  "92",
  "93",
  0,
  steps,
  calc,
  null,
];
const draft = JSON.stringify({
  learn: "Find the price of one item.",
  idea,
  rule: ["Divide the price by the count."],
  traps: [{ trap: "Comparing pack prices directly.", fix: "Compare the price of one item." }],
  summary: ["Price of one = total ÷ count."],
  figure: { type: "bar", bars: [{ label: "3 pens", value: 12 }, { label: "1 pen", value: 4 }] },
  items: [
    row(1, "Find the cost of one of 3 pens costing ₹12.", "4", "12/3", ["12 ÷ 3 = 4"]),
    row(2, "Find the cost of one of 4 books costing ₹20.", "5", "20/4", ["20 ÷ 4 = 5"]),
    row(2, "Find the cost of one of 2 bags costing ₹12.", "7", "12/2", ["12 ÷ 2 = 7"]),
  ],
});
/** Answers the blind solver by reading the shuffled options it was sent. */
function solve(prompt: string, answers: Record<string, string> = { pens: "4", books: "5" }) {
  const items = JSON.parse(prompt.slice(prompt.indexOf('[{"id":0,"body"'))) as {
    id: number;
    body: string;
    options: string[];
  }[];
  return JSON.stringify(
    items.map((q) => ({ id: q.id, choice: q.options.indexOf(answers[q.body.match(/pens|books|bags/)![0]]), steps: 2 })),
  );
}
beforeAll(async () => {
  db = await createTestDb("multi");
  owner = makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!);
  teacher = makeScope((await loadAuthedUser(db, DEMO_IDS.teacherMath))!);
  await setSwitch(db, owner, DEMO_IDS.geeta, "assistant", true);
});
it("keeps the independent solver blind, checks working by code and replaces mismatches", async () => {
  const b = await plan(spec, async () => outline);
  expect(b.parts.map((p) => [p.topic, p.count])).toEqual([
    [0, 2],
    [undefined, 1],
  ]);
  const part = await advance(b, b.parts[0], async () => draft);
  // 12 ÷ 2 = 7 is false: the program drops it before any second solving.
  expect(part.draft).toHaveLength(2);
  expect(part.notes?.join()).toContain("Arithmetic");
  expect(part.lesson?.figure?.type).toBe("bar");
  const q = part.draft[0];
  expect(repeated({ ...q, body: "Next in 1, 2, 4, 8, ?" }, { ...q, body: "Finish 1,2,4,8" })).toBe(true);
  expect(repeated(part.draft[0], part.draft[1])).toBe(false);
  const checked = await advance(b, part, async (prompt) => {
    expect(prompt).not.toContain("12/3");
    expect(prompt).not.toContain("12 ÷ 3");
    return solve(prompt, { pens: "91", books: "5" });
  });
  expect(checked.accepted).toHaveLength(1);
  expect(checked.state).toBe("writing");
  expect(checked.notes?.join()).toContain("different answer");
  expect(revise(b, { colour: "#ff0000" }).parts).toEqual(b.parts);
  expect(
    revise(b, { add: 10 })
      .parts.slice(2)
      .map((p) => p.count),
  ).toEqual([8, 2]);
});
it("does not let the writer's habit put every answer first", () => {
  const q = { body: "", options: ["4", "91", "92", "93"], answer: 0 };
  const places = Array.from({ length: 40 }, (_, i) => shuffled({ ...q, body: "Question " + i } as never));
  expect(new Set(places.map((p: { answer?: number }) => p.answer)).size).toBe(4);
  expect(places.every((p: { answer?: number; options: string[] }) => p.options[p.answer!] === "4")).toBe(true);
});
it("rejects a false line of working and keeps true ones", () => {
  expect(stepsHold(["Discount = ₹800 × 2/5 = ₹320.", "20% of 500 = 100", "CP = 100, SP = 120"])).toBe(true);
  expect(stepsHold(["500 × 20/100 = 120"])).toBe(false);
  expect(stepsHold(["Total = 37.5 + 35 = 72"])).toBe(false);
  expect(stepsHold(["1 ÷ 3 = 0.33"])).toBe(true);
});
it("sends a competitive chapter of one-step questions back", async () => {
  const b = await plan({ ...spec, level: "competitive", questions: 3 }, async () => outline);
  const items = [1, 2, 3].map((n) => [
    2,
    "Find the cost of one of " + (n + 2) + " pens costing ₹" + 4 * (n + 2) + ".",
    "4",
    "91",
    "92",
    "93",
    0,
    "Divide the price by the count.",
    "",
    null,
  ]);
  let part = await advance(b, b.parts[1], async () => JSON.stringify({ items }));
  part = await advance(b, part, async (prompt) => solve(prompt, { pens: "4" }).replaceAll('"steps":2', '"steps":1'));
  expect(part.accepted).toHaveLength(2);
  expect(part.accepted.every((q) => q.level === 1)).toBe(true);
  expect(part.state).toBe("writing");
  expect(part.notes?.join()).toContain("too easy");
});
it("enforces role and size limits independently of the model", () => {
  expect(turnTools("teacher").some((t) => t.name === "start_project")).toBe(true);
  expect(turnTools("branch_admin").some((t) => t.name === "start_project")).toBe(false);
  expect(() => allowed("student", spec, defaults)).not.toThrow();
  expect(() => allowed("parent", { ...spec, kind: "mock" }, defaults)).toThrow();
  expect(() => allowed("teacher", { ...spec, questions: 151 }, defaults)).toThrow();
});
it("persists chat progress, rejects foreign reads, resumes, publishes and revises without losing the original", async () => {
  const practice = JSON.stringify({
    items: [
      row(2, "Find the cost of one of 5 pens costing ₹20.", "4", "20/5", ["20 ÷ 5 = 4"]),
      row(2, "Find the cost of one of 6 books costing ₹30.", "5", "30/6", ["30 ÷ 6 = 5"]),
    ],
  });
  // Parts run side by side, so the reply is chosen by what is asked, not by order.
  const llm: ChatLlm = {
    name: "fixture",
    model: "fixture",
    async chat(messages) {
      const prompt = String(messages[0].content);
      const content = prompt.includes("Independently solve")
        ? solve(prompt)
        : prompt.includes("Plan this")
          ? outline
          : prompt.includes("Teach topicToWrite")
            ? draft
            : practice;
      return { content, toolCalls: [] };
    },
  };
  const turn = await runTurn(
    {
      ...ctx(),
      llm: {
        ...llm,
        async chat() {
          return {
            content: null,
            toolCalls: [
              {
                id: "project",
                type: "function",
                function: { name: "start_project", arguments: JSON.stringify({ project: spec }) },
              },
            ],
          };
        },
      },
    },
    "Create unit price notes for class",
  );
  const card = turn.cards.find((c) => c.type === "project");
  expect(card, turn.text).toBeDefined();
  const id = card!.id;
  await expect(owned(db, teacher, id)).rejects.toThrow();
  await expect(start(ctx(), spec)).rejects.toThrow();
  await step(db, id, undefined, llm);
  const first = await owned(db, owner, id);
  expect(first.data.book?.parts.map((p) => p.state)).toEqual(["writing", "writing"]);
  expect(await step(db, id, crypto.randomUUID(), llm)).toBeUndefined();
  await control(db, owner, id, "stop");
  expect(await step(db, id, undefined, llm)).toBeUndefined();
  await control(db, owner, id, "retry", 0);
  await db
    .update(bookProjects)
    .set({ expires: new Date(0), lease: crypto.randomUUID() })
    .where(eq(bookProjects.id, id));
  for (let i = 0; i < 6; i++) await step(db, id, undefined, llm);
  const finished = await owned(db, owner, id);
  expect(finished.data.output?.checked, JSON.stringify(finished.data)).toBe(3);
  for (const name of ["book.pdf", "print.pdf", "revision.pdf", "report.pdf", "book.epub", "book.docx"])
    expect(finished.files?.[name], name).toBeTruthy();
  expect(finished.files?.["book.pdf"]).toBeTruthy();
  const updated = await start(ctx(), { edit: { colour: "#aa0000" } });
  expect(updated.version).toBe(2);
  expect(updated.data.book?.parts).toEqual(finished.data.book?.parts);
  expect((await owned(db, owner, id)).data.spec.colour).toBeUndefined();
  await step(db, updated.id, undefined, llm);
  const red = await owned(db, owner, updated.id);
  expect(red.status).toBe("done");
  expect(red.data.calls).toBe(0);
  expect(red.files?.["book.pdf"]).not.toEqual(finished.files?.["book.pdf"]);
  await expect(start({ ...ctx(), tainted: true }, spec)).rejects.toThrow();
  await expect(start({ ...ctx(), attachments: [crypto.randomUUID()] }, spec)).rejects.toThrow();
});

it("uses dated evidence for reports and excludes undated, unsupported sources", async () => {
  const lookup = vi.spyOn(toolByName("research")!, "prepare").mockResolvedValue({
    kind: "answer",
    model: {
      facts: [
        {
          title: "Course overview",
          url: "https://example.org/course",
          date: "2026-03-12",
          passages: ["Lessons include a guided practical."],
        },
        { title: "Undated", url: "https://example.org/other", passages: ["Other material."] },
      ],
    },
  });
  const llm: ChatLlm = {
    name: "fixture",
    model: "fixture",
    async chat() {
      return { content: outline, toolCalls: [] };
    },
  };
  try {
    const row = await start(ctx(), { ...spec, kind: "report", questions: 0 });
    await step(db, row.id, undefined, llm);
    await step(db, row.id, undefined, llm);
    const book = (await owned(db, owner, row.id)).data.book!;
    expect(lookup).toHaveBeenCalledOnce();
    expect(book.sources?.map((s) => s.date)).toEqual(["2026-03-12"]);
    const part = await advance(book, book.parts[0], async (prompt) => {
      expect(prompt).toContain("guided practical");
      expect(prompt).not.toContain("Other material");
      return draft;
    });
    expect(part.state).toBe("done");
    expect(part.lesson?.idea).toContain("Meena");
    await control(db, owner, row.id, "stop");
  } finally {
    lookup.mockRestore();
  }
});

it("keeps options that name the parts of a sentence in their order", () => {
  const q = { body: "Find the part with an error.", options: ["C", "A", "D", "B"], answer: 3, explanation: "" };
  expect(shuffled(q as Parameters<typeof shuffled>[0])).toMatchObject({ options: ["A", "B", "C", "D"], answer: 1 });
});
