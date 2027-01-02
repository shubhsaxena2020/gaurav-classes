import { beforeAll, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { users } from "@/db/schema";
import { seedExam } from "@/db/seed-exam";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { runTurn } from "@/server/ai/agent/loop";
import { fileSpec, resolveSpec } from "@/server/ai/agent/documents/spec";
import { makeFile } from "@/server/ai/agent/make-file";
import { toolByName } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";
import { shownFile } from "@/components/assistant-file";
import type { ChatLlm, ChatResult } from "@/server/ai/agent/llm";
import type { FileCard } from "@/server/ai/agent/events";

let db: DB, owner: ReturnType<typeof makeScope>;
beforeAll(async () => {
  db = await createTestDb("multi");
  owner = makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!);
  for (const b of [DEMO_IDS.geeta, DEMO_IDS.kalyanpur, DEMO_IDS.kakadeo]) await setSwitch(db, owner, b, "assistant", true);
}, 120_000);

const call = (name: string, args: object) => ({ id: crypto.randomUUID(), type: "function" as const, function: { name, arguments: JSON.stringify(args) } });
const script = (...replies: ChatResult[]): ChatLlm => {
  let n = 0;
  return { name: "scripted", model: "scripted", async chat(messages) {
    if (String(messages[0].content).startsWith("TASK:") || String(messages.at(-1)!.content).startsWith("ORDER:")) return { content: "{}", toolCalls: [] };
    return replies[Math.min(n++, replies.length - 1)];
  } };
};
const ctx = (results = new WorkResults()) => ({ db, scope: owner, ip: "", now: new Date(), results });

// a. A question answered from records is not an order.
it("keeps no order when every listed part is only a question to answer", async () => {
  // The mark itself must be taken: without this the rest also holds where the call is simply rejected.
  const tool = toolByName("order_parts")!, asked = ctx();
  const kept = await tool.prepare(asked as never, tool.schema.parse({ parts: [{ part: "Count active students", done: false, only_answer: true }] }));
  expect(kept).toMatchObject({ model: { not_an_order: true } });
  expect((asked as { parts?: unknown }).parts).toBeUndefined();
  const events: string[] = [];
  const llm = script(
    { content: null, toolCalls: [call("order_parts", { parts: [{ part: "Count active students", done: false, only_answer: true }, { part: "Count overdue", done: false, only_answer: true }] })] },
    { content: "Here are both answers.", toolCalls: [] });
  const result = await runTurn({ ...ctx(), llm }, "How many students, and how many are late?", e => events.push(e.type));
  expect(events).not.toContain("job");
  expect(result.job).toBeUndefined();
  expect(result.text).toBe("Here are both answers.");
  expect(toolByName("order_parts")!.description).toMatch(/never.*answered from records/i);
});

// b. The card is the only pointer to the file.
it("does not repeat the file card in the text", async () => {
  const llm = script(
    { content: null, toolCalls: [call("query_data", { dataset: "fees" })] },
    { content: null, toolCalls: [call("make_file", { format: "pdf", title: "Highest Outstanding Fees", blocks: [{ type: "table", ref: "R1", sort_by: "balance", descending: true, top: 10 }, { type: "paragraph", text: "The ten highest balances." }] })] },
    { content: "The one-page PDF is ready. It lists the ten highest unpaid balances.\n\nDownload the PDF — Highest Outstanding Fees", toolCalls: [] });
  const result = await runTurn({ ...ctx(), llm }, "Make a PDF of the ten largest balances");
  const card = result.cards.find(c => c.type === "file") as FileCard;
  expect(card).toBeTruthy();
  expect(result.text).toContain("The one-page PDF is ready.");
  expect(result.text).not.toMatch(/Download the PDF|Ready to download|\.pdf/);
  // c. A list made only from records gives the person nothing to check.
  expect(card.title).not.toContain("Please check");
});

// c. Written text is named.
it("says what to check when the assistant wrote text", async () => {
  const card = await makeFile(ctx(), { format: "docx", title: "Notice", blocks: [{ type: "paragraph", text: "The centre stays closed on Monday. Classes start again on Tuesday." }] });
  expect(card.title).toContain("Please check the wording of the written paragraph");
});

// d. "Another set" is only what the person asked for with that button.
it("shows the card as it now is, and an extra set only after it was asked for", () => {
  const first = { type: "file", title: "List", href: "/a" } as FileCard, final = { ...first, title: "List · final" }, set = { ...first, href: "/b" };
  expect(shownFile(final, undefined)).toBe(final);
  expect(shownFile(final, { from: "/a", file: set })).toBe(set);
  expect(shownFile({ ...first, href: "/c" }, { from: "/a", file: set }).href).toBe("/c");
});

// e. A top list cut through equal amounts says so. The demo's own records, as the live demo loads them.
it("says how many more share the last amount of a cut list", async () => {
  const demo = await createTestDb(false);
  await seedExam(demo);
  const [boss] = await demo.select().from(users).where(eq(users.role, "super_admin"));
  const results = new WorkResults(), query = toolByName("query_data")!;
  await query.prepare({ db: demo, scope: makeScope((await loadAuthedUser(demo, boss.id))!), ip: "", now: new Date(), results }, query.schema.parse({ dataset: "fees" }));
  const rows = results.get("R1")!.rows;
  // These records hold nine balances of 10,000, one of 9,200 and then many of 9,000: twelve rows cut through the last group.
  const balances = rows.map(r => Number(r.balance)), at = balances.filter(n => n === 9000).length;
  expect(at).toBe(18);
  const spec = (top: number) => resolveSpec(fileSpec.parse({ format: "pdf", title: "Balances", blocks: [{ type: "table", ref: "R1", sort_by: "balance", descending: true, top }] }), results, new Date(), undefined as never);
  expect(JSON.stringify((await spec(12)).blocks)).toContain(at + " rows have ₹9,000, the same as the last row here; this list shows 2 of them.");
  expect((await spec(rows.length)).cuts).toEqual([]);
}, 240_000);
