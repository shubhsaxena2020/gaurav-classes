import { beforeAll, expect, it, vi } from "vitest";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { runTurn } from "@/server/ai/agent/loop";
import type { ChatLlm } from "@/server/ai/agent/llm";
import "@/server/ai/agent/make-file";
import { office } from "@/server/ai/agent/attachment-office";
import { previewDocument } from "@/actions/assistant-file-preview";
import { assistantContext } from "@/server/ai/agent/request";
import { download } from "@/server/ai/agent/documents/download";
import { fileRequest } from "@/server/ai/agent/documents/spec";
import { toolByName } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";

vi.mock("@/server/ai/agent/request", () => ({ assistantContext: vi.fn() }));

let db: DB;
beforeAll(async () => {
  db = await createTestDb("multi");
  await setSwitch(db, await owner(), DEMO_IDS.geeta, "assistant", true);
}, 120_000);
const owner = async () => makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!);

// The model says the same thing again when asked to correct it.
const says = (content: string): ChatLlm => ({ name: "scripted", model: "scripted", chat: async messages =>
  ({ content: String(messages[0].content).startsWith("TASK:") || String(messages.at(-1)!.content).startsWith("ORDER:") ? "{}" : content, toolCalls: [] }) });
const reply = async (asked: string, content: string) => (await runTurn({ db, scope: await owner(), ip: "", llm: says(content) }, asked)).text;

it.each([
  ["fee in words", "The fee for our banking batch is twelve thousand rupees.", /twelve thousand/],
  ["selections in Hindi", "हमारे 640 विद्यार्थियों का चयन हो चुका है।", /640/],
  ["timing", "Our classes run from 7 am to 9 pm.", /7 am/],
  ["ratio", "9 out of 10 of our students clear the exam.", /9 out of 10/],
  ["Hinglish", "Hamari fees barah hazaar rupaye hai.", /barah hazaar/],
])("does not say an invented centre %s in a reply", async (_name, content, gone) => {
  const text = await reply("Write a short welcome message", "Welcome to the new session. " + content);
  expect(text).not.toMatch(gone);
  expect(text).toContain("Welcome to the new session.");
}, 120_000);

it.each([
  ["Explain how to find 15 times 30", "First we multiply 15 by 30. We get 450 as our result."],
  ["Draft a reply to a parent: timing is 7 am to 9 pm", "Thank you for asking. Our classes run from 7 am to 9 pm."],
  ["How should a student revise?", "Our advice is to revise for 2 hours each day and take 3 mock tests a week."],
])("keeps an honest reply: %s", async (asked, content) => {
  expect(await reply(asked, content)).toContain(content);
}, 120_000);

it("shows worked values, not a placeholder, when a file the assistant made is opened", async () => {
  const scope = await owner();
  vi.mocked(assistantContext).mockResolvedValue({ db, scope, child: undefined, ip: "" });
  const made = await toolByName("make_file")!.prepare({ db, scope, ip: "", now: new Date(), results: new WorkResults(), refused: [], userText: "Make a budget: rent 40, ink 55" } as never,
    fileRequest.parse({ title: "Budget", format: "xlsx", blocks: [{ type: "own_table", columns: ["Item", "Cost", "Note"],
      rows: [["Rent", 40, "=IF(B2>50,\"High\",\"Low\")"], ["Ink", 55, "=IF(B3>50,\"High\",\"Low\")"], ["Total", "=SUM(B2:B3)", ""]] }] }));
  const id = (made as { card: { href: string } }).card.href.split("/").pop()!;
  const shown = (await previewDocument(id))!;
  expect(shown).not.toContain("[formula omitted]");
  for (const value of ["95", "Low", "High"]) expect(shown).toContain(value);
  expect(shown).not.toContain("SUM(");
  // A workbook somebody uploads is still read without its formulas' results.
  const bytes = Buffer.from(await (await download(db, scope, id, false))!.arrayBuffer());
  expect(office(bytes).parts[0].text).toContain("[formula omitted]");
}, 120_000);
