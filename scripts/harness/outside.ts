// Run: npx tsx scripts/harness/outside.ts <first|second|orders> [id ...]. Invented records only.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { chatThread } from "@/server/ai/agent/chat-thread";
import { runTurn } from "@/server/ai/agent/loop";
import { openAiChat } from "@/server/ai/agent/llm";
import { goBase, goHeaders } from "@/server/ai/agent/harness/go";
import { download } from "@/server/ai/agent/documents/download";
import { fixture } from "./cases";
import * as jobs from "./outside-jobs";

const model = "iceman-contributor-free";
async function main() {
  const [set, ...only] = process.argv.slice(2);
  const list = (jobs as unknown as Record<string, jobs.Job[]>)[set];
  if (!list) throw Error("Choose a set");
  const out = "../gc-logs/agent-harness/round3/" + set + "/";
  mkdirSync(out, { recursive: true });
  delete process.env.AI_HARNESS;
  process.loadEnvFile("../gc-refs/secrets/opencode-go.env");
  const apiKey = process.env.OPENCODE_GO_KEY;
  if (!apiKey) throw Error("Missing Go key");
  const f = await fixture(2);
  let limited = false;
  const queue = list.filter(j => only.length ? only.includes(j.id) : !existsSync(out + j.id + ".json"));
  async function one(job: jobs.Job) {
    const thread = randomUUID(), scope = await f.scope(job.role);
    const calls: { ms: number; first?: number; tools: string[] }[] = [], tools: string[] = [], statuses: number[] = [];
    const running = new Map<string, number>(), steps: { label: string; ms: number }[] = [];
    const base = openAiChat({ baseUrl: goBase, apiKey: apiKey!, model, extraHeaders: goHeaders(thread) }, async (url, init) => {
      if (String(url) !== goBase + "/chat/completions" || JSON.parse(String(init?.body)).model !== model) throw Error("Unexpected route");
      const res = await fetch(url, init);
      statuses.push(res.status);
      if (res.status === 429) limited = true;
      return res;
    }, true);
    const llm: typeof base = { ...base, name: "opencode-go", async chat(messages, opts) {
      const from = Date.now();
      let first: number | undefined;
      const result = await base.chat(messages, { ...opts, onText: t => { first ??= Date.now() - from; opts?.onText?.(t); } });
      calls.push({ ms: Date.now() - from, first, tools: result.toolCalls.map(c => c.function.name), args: result.toolCalls.map(c => c.function.arguments.slice(0, 1500)) } as (typeof calls)[number]);
      return result;
    } };
    const start = Date.now();
    let row: Record<string, unknown>;
    try {
      const r = await chatThread.run(thread, () => runTurn({ db: f.db, scope, ip: "", llm, signal: AbortSignal.timeout(230_000),
        onToolResult(name, error) { tools.push(name + (error ? " — " + error.slice(0, 200) : "")); },
      }, job.ask, e => {
        if (e.type !== "step") return;
        if (e.step.status === "running") running.set(e.step.id, Date.now());
        else if (running.has(e.step.id)) steps.push({ label: e.step.label, ms: Date.now() - running.get(e.step.id)! });
      }));
      const ms = Date.now() - start, files: string[] = [];
      for (const card of r.cards) {
        if (card.type !== "file") continue;
        for (const file of [card, card.answerKey]) {
          if (!file) continue;
          const res = await download(f.db, scope, file.href.split("/").pop()!, false);
          if (!res) continue;
          const name = job.id + "-" + files.length + "." + file.format;
          writeFileSync(out + name, Buffer.from(await res.arrayBuffer()));
          files.push(name);
        }
      }
      row = { ...job, answer: r.text, outcome: r.outcome, offline: r.offline, ms, calls, tools, statuses, steps, files, cards: r.cards };
    } catch (error) {
      row = { ...job, error: String(error), ms: Date.now() - start, calls, tools, statuses };
    }
    writeFileSync(out + job.id + ".json", JSON.stringify(row, null, 2));
    console.log(job.id, Math.round(Number(row.ms) / 1000) + "s", statuses.join(","), tools.map(t => t.split(" — ")[0]).join(" "), row.error ? "ERROR " + row.error : "");
  }
  await Promise.all([0, 1, 2].map(async () => {
    for (let job = queue.shift(); job && !limited; job = queue.shift()) await one(job);
  }));
  if (limited) console.log("Stopped: the provider reported a limit.");
  process.exit(0);
}
main().catch(e => { console.error(String(e)); process.exit(1); });
