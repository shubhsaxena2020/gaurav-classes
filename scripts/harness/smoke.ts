import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { createTestDb } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { runTurn } from "@/server/ai/agent/loop";
import { download } from "@/server/ai/agent/documents/download";
import { parseAttachment } from "@/server/ai/agent/files";
import type { ChatLlm } from "@/server/ai/agent/llm";
import { docker } from "./docker";

async function main() {
  const db = await createTestDb("multi");
  const scope = makeScope((await loadAuthedUser(db, ids.owner))!);
  await setSwitch(db, scope, ids.geeta, "assistant", true);
  const rows = await db.execute(sql`select count(*)::int as n from students where branch_id = ${ids.geeta} and deleted_at is null`);
  const count = Number((rows as unknown as { rows: { n: number }[] }).rows[0].n);
  let step = 0;
  const first = Date.now();
  const llm: ChatLlm = { name: "fixture", model: "fixture", async chat(messages, options) {
    const last = messages.at(-1)?.content ?? "";
    const call = (name: string, args: object) => {
      assert(options?.tools?.some(t => t.function.name === "school_" + name), "Missing " + name);
      return { content: null, toolCalls: [{ id: "c" + step, type: "function" as const,
        function: { name: "school_" + name, arguments: JSON.stringify(args) } }] };
    };
    console.log("fixture", Date.now() - first, step, last.slice(0, 190));
    switch (++step) {
      case 1: return call("query_data", { dataset: "students", period: "any", columns: ["student"] });
      case 2:
        assert(last.includes('"row_count":' + count));
        return call("make_file", { title: "Class roster", format: "pdf", ref: "R1" });
      case 3:
        assert(last.includes("Class roster"));
        return call("deliver_file", { draft: last.match(/"draft":"([^"]+)"/)?.[1] });
      case 4:
        assert(last.includes("delivered"));
        return { content: count + " students.", toolCalls: [] };
      default: throw Error("Unexpected call");
    }
  } };
  const result = await runTurn({ db, scope, ip: "", llm, harness: docker, signal: AbortSignal.timeout(55000) },
    "How many students are on file? Make a PDF of the roster.");
  assert.equal(result.text, count + " students.");
  const card = result.cards.find(c => c.type === "file");
  assert(card?.format === "pdf");
  const res = await download(db, scope, card.href.split("/").pop()!, false);
  assert(res);
  const parsed = await parseAttachment(new File([await res.arrayBuffer()], card.name));
  assert(parsed.text.includes("Class roster"));
  console.log("PASS", count, "students,", parsed.size, "bytes", Date.now() - first, "ms");
}
main().catch(error => { console.error(error); process.exitCode = 1; });

