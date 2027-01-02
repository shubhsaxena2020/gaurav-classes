import { beforeAll, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { bookProjects } from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { makeScope, type Scope } from "@/server/scope";
import { loadAuthedUser } from "@/server/auth-core";
import { setSwitch } from "@/server/ai/service";
import { runTurn, turnTools } from "@/server/ai/agent/loop";
import { advance, plan, repeated, specification } from "@/server/ai/agent/projects/author";
import { allowed, control, defaults, owned, revise, start } from "@/server/ai/agent/projects/store";
import { toolByName } from "@/server/ai/agent/tools";
import { step } from "@/server/ai/agent/projects/worker";
import type { ChatLlm } from "@/server/ai/agent/llm";

vi.mock("next/server", async (real) => ({ ...(await real<typeof import("next/server")>()), after: vi.fn() }));
let db: DB, owner: Scope, teacher: Scope;
const ctx = () => ({ db, scope: owner, ip: "", now: new Date() });
const spec = specification.parse({ kind: "notes", brief: "Unit prices", pages: 4, questions: 1, chapters: 1 });
const outline = JSON.stringify({ title: "Shop smarter", terms: ["price"], style: "clear", chapters: ["Unit price"] });
const draft = JSON.stringify({
  explanation: "To compare two deals, divide the full price by the number of items in the pack.",
  rule: "Divide by the count.",
  mistake: "Keep the units consistent.",
  items: [
    ["Find the cost of one of 3 pens costing 12.", "3", "4", "5", "6", 1, "Divide 12 by 3.", "12/3"],
    ["Find the cost of one of 4 pens costing 20.", "3", "4", "5", "6", 2, "Divide 20 by 4.", "20/4"],
    ["Find the cost of one of 2 pens costing 12.", "3", "4", "5", "6", 0, "Incorrect calculation.", "12/2"],
  ],
});
const verdict = '[{"id":0,"choice":1},{"id":1,"choice":2}]';
beforeAll(async () => {
  db = await createTestDb("multi");
  owner = makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!);
  teacher = makeScope((await loadAuthedUser(db, DEMO_IDS.teacherMath))!);
  await setSwitch(db, owner, DEMO_IDS.geeta, "assistant", true);
});
it("keeps the independent solver blind and replaces mismatches", async () => {
  const b = await plan(spec, async () => outline);
  const part = await advance(b, b.parts[0], async () => draft);
  expect(part.draft).toHaveLength(2);
  const q = part.draft[0];
  expect(repeated({ ...q, body: "Next in 1, 2, 4, 8, ?" }, { ...q, body: "Finish 1,2,4,8" })).toBe(true);
  expect(repeated(part.draft[0], part.draft[1])).toBe(false);
  const checked = await advance(b, part, async (prompt) => {
    expect(prompt).not.toContain("12/3");
    expect(prompt).not.toContain("Divide");
    return '[{"id":0,"choice":0},{"id":1,"choice":2}]';
  });
  expect(checked.accepted).toHaveLength(1);
  expect(checked.state).toBe("writing");
  expect(checked.rejected).toBe(2);
  expect(revise(b, { colour: "#ff0000" }).parts).toEqual(b.parts);
  expect(
    revise(b, { add: 10 })
      .parts.slice(1)
      .map((p) => p.count),
  ).toEqual([8, 2]);
});
it("enforces role and size limits independently of the model", () => {
  expect(turnTools("teacher").some((t) => t.name === "start_project")).toBe(true);
  expect(turnTools("branch_admin").some((t) => t.name === "start_project")).toBe(false);
  expect(() => allowed("student", spec, defaults)).not.toThrow();
  expect(() => allowed("parent", { ...spec, kind: "mock" }, defaults)).toThrow();
  expect(() => allowed("teacher", { ...spec, questions: 151 }, defaults)).toThrow();
});
it("persists chat progress, rejects foreign reads, resumes, publishes and revises without losing the original", async () => {
  const responses = [outline, draft, verdict];
  const llm: ChatLlm = {
    name: "fixture",
    model: "fixture",
    async chat() {
      return { content: responses.shift()!, toolCalls: [] };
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
  expect(first.data.book?.parts[0].state).toBe("writing");
  expect(await step(db, id, crypto.randomUUID(), llm)).toBeUndefined();
  await control(db, owner, id, "stop");
  expect(await step(db, id, undefined, llm)).toBeUndefined();
  await control(db, owner, id, "retry", 0);
  await db
    .update(bookProjects)
    .set({ expires: new Date(0), lease: crypto.randomUUID() })
    .where(eq(bookProjects.id, id));
  for (let i = 0; i < 3; i++) await step(db, id, undefined, llm);
  const finished = await owned(db, owner, id);
  expect(finished.data.output?.checked, JSON.stringify(finished.data)).toBe(2);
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
    await control(db, owner, row.id, "stop");
  } finally {
    lookup.mockRestore();
  }
});
