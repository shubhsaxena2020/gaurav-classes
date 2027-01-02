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

const answer = "SSC CGL Morning has the most active students, 24.";

/** Asks for the table as "show it on screen", then answers from the rows it was handed, or says nothing it was not handed. */
function model(args: Record<string, unknown>, reply: (toolResult: string) => string) {
  const seen: string[] = [];
  const llm: ChatLlm = { name: "demo", model: "demo", async chat(messages: ChatMessage[]) {
    const say = (content: string, ...toolCalls: ChatResult["toolCalls"]) => ({ content, toolCalls });
    const last = messages.at(-1)!;
    if (last.role === "user") return say("", { id: crypto.randomUUID(), type: "function", function: { name: "query_data", arguments: JSON.stringify(args) } });
    if (last.role === "tool") seen.push(String(last.content));
    return say(seen.length ? reply(seen[0]) : "");
  } };
  return { llm, seen };
}
const query = (dir: "asc" | "desc") => ({ dataset: "batches", columns: ["batch", "enrolled"], sort: { column: "enrolled", direction: dir }, screen_only: true });

for (const dir of ["desc", "asc"] as const) {
  it(`answers a which question in words after a table for the screen, record sorted ${dir}`, async () => {
    const { llm, seen } = model(query(dir), () => answer);
    const r = await runTurn({ db, scope, ip: "", llm }, "And which batch has the most active students?");
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toContain("Invalid arguments");
    expect(r.text).toContain("SSC CGL Morning");
    expect(r.text).not.toMatch(/matching record/);
    expect(r.cards.filter(c => c.type === "report").length).toBeLessThanOrEqual(1);
  }, 60_000);
}

it("keeps both names when first place is tied", async () => {
  const tie = "SSC CGL Morning and Banking Evening are level at 24 active students each.";
  const { llm, seen } = model(query("desc"), () => tie);
  const r = await runTurn({ db, scope, ip: "", llm }, "Which batch has the most active students?");
  expect(r.text).toContain("SSC CGL Morning");
  expect(r.text).toContain("Banking Evening");
  expect(seen[0]).not.toContain("Invalid arguments");
  expect(r.text).not.toMatch(/matching record/);
}, 60_000);
