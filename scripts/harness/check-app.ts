import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { runTurn } from "@/server/ai/agent/loop";
import { chatThread } from "@/server/ai/agent/chat-thread";
import type { ToolCall } from "@/server/ai/agent/llm";
import { fixture } from "./cases";
import { grade } from "./grade";

const call = (name: string, args: object): ToolCall => ({
  type: "function", id: randomUUID(), function: { name, arguments: JSON.stringify(args) },
});
async function main() {
  const f = await fixture(2);
  for (const n of [5,29,19,20,21,22,23,24,31,26,32]) {
    const t = f.tasks[n-1];
    const batch = "SSC Morning";
    const query = call("query_data", { dataset: n === 29 ? "batches" : "enrolments",
      filters: [{ column: "batch", op: "is", value: batch }], columns: n === 29 ? ["capacity"] : ["student"],
      period: "any", show: n !== 26, screen_only: n === 5 });
    const maths = { subject: "Maths", chapter: "Percentages", count: n === 31 ? 10 : t.count };
    const bank = n === 31 ? { batch, sections: [maths, { subject: "Reasoning", chapter: "Sequences", count: 10 }] } : { batch: batch + " Maths", ...maths };
    const file = call("make_file", { title: "Practice", format: t.format, complete: true, blocks: [{ type: "questions", bank, with_answers: t.key }] });
    const tools = n === 32 ? [call("person_report", { name: "Demo Student", delivery: "pdf_and_docx" })] :
      n === 26 ? [query,call("open_page",{ page:"attendance" })] :
      n === 5 ? [query] : n === 29 ? [query, call("do_action",{ action: "add_expense", values: { purpose: "chalk", amount: 75 } })] : [file];
    const events: string[] = [];
    let calls = 0;
    const scopeForTurn = await f.scope(t.role);
    const r = await chatThread.run(randomUUID(), () => runTurn({ db: f.db, scope: scopeForTurn, ip: "",
      llm: { name: "scripted", model: "fixture", async chat() {
        if (++calls === 1) return { content: null, toolCalls: tools };
        if (n === 26 && calls === 2) return { content:null,toolCalls:[call("make_file",{
          title: "Roster", format: "pdf", blocks: [{ type: "table", ref: "R1" }], complete: true,
        })] };
        return { content: "See the checked details.", toolCalls: [] };
      } }, onToolResult(name,error) { if (error) console.log(name,error); },
    }, t.question, e => { if (e.type === "card" || e.type === "text") events.push(e.type); }));
    const result = await grade(f,n,r);
    console.log(n, calls, events, result.checks);
    if (!result.pass) console.log(r.text, result.docs.map(d => d.text.slice(0,600)));
    assert.equal(result.pass,true);
    assert.equal(events[0],"card");
    assert.equal(calls,n === 29 || n === 26 ? 2 : 1);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
