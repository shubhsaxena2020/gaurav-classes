import { beforeAll, expect, it } from "vitest";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { runTurn } from "@/server/ai/agent/loop";
import type { ChatLlm, ChatMessage, ChatResult } from "@/server/ai/agent/llm";

let db: DB, scope: ReturnType<typeof makeScope>;
beforeAll(async () => {
  db = await createTestDb("multi");
  const owner = makeScope((await loadAuthedUser(db, ids.owner))!)!;
  for (const b of [ids.geeta, ids.kalyanpur, ids.kakadeo]) await setSwitch(db, owner, b, "assistant", true);
  scope = owner;
}, 120_000);

const deck = (slides: number) => ({ format: "pptx", title: "Ratio", blocks: Array.from({ length: slides }, (_, i) => [
  ...i ? [{ type: "page_break" }] : [], { type: "heading", text: "Idea " + "abcdefghij"[i] }, { type: "paragraph", text: "A ratio compares two amounts of the same kind, as boys to girls." }]).flat() });

/** Writes short decks until it has made `short` of them, then the full one. The judge asks for ten slides. */
function model(short: number) {
  const seen: string[] = [];
  let made = 0;
  const llm: ChatLlm = { name: "demo", model: "demo", async chat(messages: ChatMessage[]) {
    const say = (content: string, ...toolCalls: ChatResult["toolCalls"]) => ({ content, toolCalls });
    if (String(messages[0].content).startsWith("TASK:CHECKFILE")) return say(JSON.stringify({ counts: [{ unit: "slides", asked: 10, found: 10 }], missing: [], instructions: false }));
    const last = messages.at(-1)!;
    if (last.role === "tool") seen.push(String(last.content));
    if (last.role === "user" || String(last.content).includes("Call make_file once more")) return say("", { id: crypto.randomUUID(), type: "function", function: { name: "make_file", arguments: JSON.stringify(deck(made++ < short ? 2 : 10)) } });
    return say("Your files are ready.");
  } };
  return { llm, seen };
}
const order = "Make a ten slide presentation on ratio for beginners as PowerPoint.";

it("makes a short deck again once, and hands over only the full one", async () => {
  const { llm, seen } = model(1);
  const r = await runTurn({ db, scope, ip: "", llm }, order);
  expect(seen[0]).toMatch(/10 slides were asked for and the file has [23]/);
  expect(r.cards.filter(c => c.type === "file")).toHaveLength(1);
  expect(r.text).not.toMatch(/not complete/);
}, 60_000);

it("never calls a file ready that is still short after the second try", async () => {
  const { llm } = model(5);
  const r = await runTurn({ db, scope, ip: "", llm }, order);
  expect(r.text).toMatch(/not complete: 10 slides were asked for and the file has [23]/);
  expect(r.text).not.toMatch(/ready/i);
  expect(r.cards.filter(c => c.type === "file")).toHaveLength(1);
}, 60_000);

it("writes speaker notes and reads them back from the file", async () => {
  const { fileSpec, resolveSpec } = await import("@/server/ai/agent/documents/spec");
  const { slides } = await import("@/server/ai/agent/documents/slides");
  const { readBack } = await import("@/server/ai/agent/documents/verify");
  const spec = fileSpec.parse({ format: "pptx", title: "Ratio", blocks: [{ type: "heading", text: "Idea" }, { type: "paragraph", text: "A ratio compares amounts." }, { type: "speaker_notes", text: "Ask the class for an example." }] });
  const doc = await resolveSpec(spec, { all: () => [], get: () => undefined } as never, new Date(), undefined as never);
  const out = await slides(doc);
  expect(await readBack(new Uint8Array(out.bytes), "pptx")).toMatchObject({ unit: "slides", count: 2, notes: 1 });
});

it("reads the words of a workbook, not only their numbers", async () => {
  const { default: ExcelJS } = await import("exceljs");
  const { readBack, outline } = await import("@/server/ai/agent/documents/verify");
  const book = new ExcelJS.Workbook();
  book.addWorksheet("Risk list").addRows([["Risk", "Owner"], ["Rain on the day", "Office"]]);
  const held = await readBack(new Uint8Array(await book.xlsx.writeBuffer()), "xlsx");
  expect(outline(held)).toContain("Rain on the day | Office");
});

it("prints one letter on an option that was saved with its own", async () => {
  const { arrange } = await import("@/server/ai/agent/documents/paper");
  const paper = arrange({ title: "T", durationMin: 10 }, [{ type: "mcq_single", subjectName: "Maths", marks: 100, negative: 0, body: "2 + 2?", explanation: "4", answer: { options: [1] }, options: ["A. 3", "B. 4", "C. 5", "D. 6"] }], { type: "questions" });
  expect(paper.questions[0].options).toEqual(["A. 3", "B. 4", "C. 5", "D. 6"]);
});
