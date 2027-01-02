// Offline integration checks only. No model, external data, host-generated source or shell.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { fixture } from "./cases";
import { files } from "@/server/ai/agent/harness/files";
import { reports } from "@/server/ai/agent/harness/reports";
import { parseAttachment } from "@/server/ai/agent/files";
import { download } from "@/server/ai/agent/documents/download";
import type { FileCard } from "@/server/ai/agent/events";
import { WorkResults } from "@/server/ai/agent/work";
import { toolsFor } from "@/server/ai/agent/tools";
import "@/server/ai/agent/loop";

async function main() {
  const { db, scope, tasks, bank, roster } = await fixture();
  const dir = await mkdtemp(resolve("../gc-logs/agent-harness/check-"));
  const render = async (input: unknown) => {
    await writeFile(resolve(dir, "input.json"), JSON.stringify(input));
    const { stdout } = await promisify(execFile)("python", [resolve("src/server/ai/agent/harness/render.py")],
      { cwd: dir, timeout: 10000, maxBuffer: 5000000 });
    return JSON.parse(stdout);
  };
  try {
    const range = process.argv[2] === "papers" ? [18,24] : [10,18];
    for (let i = range[0]; i < range[1]; i++) {
      const task = tasks[i];
      const ctx = { db, scope: await scope(task.role), ip: "", now: new Date(), results: new WorkResults(), userText: task.question };
      const cards: FileCard[] = [];
      const [make, deliver] = files(ctx, c => cards.push(c));
      const drafts: { draft: string; preview: string }[] = [];
      const run = async (args: object) => {
        const checked = await make.call(args as Record<string, unknown>, render) as typeof drafts[number];
        assert(checked.preview);
        drafts.push(checked);
        return checked;
      };
      if (task.count) {
        const paper = reports(ctx, async () => "", { ...make, call: run }).find(t => t.name === "make_paper")!;
        await paper.call({ format: task.format, batch: "SSC Morning", subject: "Maths", chapter: "Percentages", count: task.count, key: task.key }, render);
      } else {
        const columns = [["student"],["student"],["student","balance"],["batch","capacity","enrolled"],
          ["batch","total"],["total","paid","balance"],["student"],["student","school"]][i-10];
        const dataset = ["enrolments","enrolments","fees","batches","fees","fees","enrolments","students"][i-10];
        const query = toolsFor(ctx.scope.role).find(t => t.name === "query_data")!;
        const args = { dataset, columns, period: "any", filters: [{
          column: dataset === "students" ? "batches" : "batch", op: "contains", value: "SSC Morning",
        }] };
        const result = await query.prepare(ctx, query.schema.parse(args));
        assert.equal(result.kind, "answer", JSON.stringify(result).slice(0,180));
        if (i === 17) assert.equal(ctx.results.get("R1")?.rows.length, roster.length);
        await run({ format: task.format, title: "SSC Morning", ref: "R1" });
      }
      assert.equal(cards.length, 0);
      const outputs: string[] = [];
      for (const { draft } of drafts) {
        await deliver.call({ draft }, render);
        const card = cards.at(-1)!;
        const id = card.href.split("/").pop()!;
        assert.equal(await download(db, await scope(task.role === "owner" ? "teacher" : "owner"), id, false), null);
        const response = await download(db, ctx.scope, id, false);
        assert(response);
        const file = await parseAttachment(new File([await response.arrayBuffer()], card.name));
        assert.equal(file.kind, task.format);
        outputs.push(file.text.replace(/\s+/g, " "));
      }
      assert.equal(outputs.length, task.key ? 2 : 1);
      for (const v of task.expected) assert(outputs[0].includes(String(v)), "Missing " + v);
      if (task.count) {
        const included = bank.filter(q => outputs[0].includes(q.body)).sort((a,b) => outputs[0].indexOf(a.body) - outputs[0].indexOf(b.body));
        assert.equal(included.length, task.count);
        assert.equal(outputs[0].includes("One fifth"), false);
        if (task.key) included.forEach((q,j) => {
          assert(outputs[1].includes((j+1) + ". " + q.letter));
          assert(outputs[1].includes("is " + q.correct + "."));
        });
      }
      console.log("PASS", i+1, task.format, outputs.length);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
