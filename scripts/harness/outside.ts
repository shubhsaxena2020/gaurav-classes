// Run: npx tsx scripts/harness/outside.ts <first|second|orders|third> [id ...]. Invented records only.
// A long order is carried on the same way the screen does it. Model calls that failed are logged as [ai-fail] lines with their cause.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { chatThread } from "@/server/ai/agent/chat-thread";
import { continueTurn, runTurn } from "@/server/ai/agent/loop";
import { openAiChat } from "@/server/ai/agent/llm";
import { goBase, goHeaders } from "@/server/ai/agent/harness/go";
import { download } from "@/server/ai/agent/documents/download";
import { fixture } from "./cases";
import * as jobs from "./outside-jobs";

// As the live site runs: Iceman, with the spare for a step it is slow on, and no second route.
const model = "iceman-contributor-free", spare = "gpt-6-luna";
async function main() {
  const [set, ...only] = process.argv.slice(2);
  const list = (jobs as unknown as Record<string, jobs.Job[]>)[set];
  if (!list) throw Error("Choose a set");
  const out = "../gc-logs/agent-harness/" + (process.env.HARNESS_OUT || "round4") + "/" + set + "/";
  mkdirSync(out, { recursive: true });
  delete process.env.AI_HARNESS;
  process.loadEnvFile("../gc-refs/secrets/opencode-go.env");
  const apiKey = process.env.OPENCODE_GO_KEY;
  if (!apiKey) throw Error("Missing Go key");
  const f = await fixture(2);
  let limited = false, throttled = 0;
  const queue = list.filter(j => only.length ? only.includes(j.id) : !existsSync(out + j.id + ".json"));
  async function one(job: jobs.Job) {
    const thread = randomUUID(), scope = await f.scope(job.role);
    const calls: { ms: number; first?: number; tools: string[] }[] = [], tools: string[] = [], statuses: number[] = [];
    const running = new Map<string, number>(), steps: { label: string; ms: number }[] = [];
    const base = openAiChat({ baseUrl: goBase, apiKey: apiKey!, model, fallbackModel: spare, extraHeaders: goHeaders(thread) }, async (url, init) => {
      if (String(url) !== goBase + "/chat/completions" || ![model, spare].includes(JSON.parse(String(init?.body)).model)) throw Error("Unexpected route");
      const res = await fetch(url, init);
      statuses.push(res.status);
      if (res.status >= 400) console.log("[ai-http] job=" + job.id + " status=" + res.status + " " + (await res.clone().text()).slice(0, 160));
      if (res.status === 429 && ++throttled >= 2000) limited = true;
      return res;
    }, false);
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
      const clientId = randomUUID(), requests: { ms: number; status?: string; parts?: unknown }[] = [];
      const ctx = () => ({ db: f.db, scope, ip: "", llm, signal: AbortSignal.timeout(260_000),
        onToolResult(name: string, error?: string) { tools.push(name + (error ? " — " + error.slice(0, 200) : "")); } });
      const onEvent: Parameters<typeof runTurn>[2] = e => {
        if (e.type !== "step") return;
        if (e.step.status === "running") running.set(e.step.id, Date.now());
        else if (running.has(e.step.id)) steps.push({ label: e.step.label, ms: Date.now() - running.get(e.step.id)! });
      };
      let from = Date.now();
      let r = await chatThread.run(thread, () => runTurn({ ...ctx(), clientId }, job.ask, onEvent));
      requests.push({ ms: Date.now() - from, status: r.job?.status, parts: r.job?.parts });
      while (r.job?.status === "waiting" && r.job.auto && !limited) {
        from = Date.now();
        r = await chatThread.run(thread, () => continueTurn(ctx(), clientId, onEvent));
        requests.push({ ms: Date.now() - from, status: r.job?.status, parts: r.job?.parts });
      }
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
      row = { ...job, requests, answer: r.text, outcome: r.outcome, offline: r.offline, ms, calls, tools, statuses, steps, files, cards: r.cards };
    } catch (error) {
      row = { ...job, error: String(error), ms: Date.now() - start, calls, tools, statuses };
    }
    writeFileSync(out + job.id + ".json", JSON.stringify(row, null, 2));
    console.log(job.id, Math.round(Number(row.ms) / 1000) + "s", statuses.join(","), tools.map(t => t.split(" — ")[0]).join(" "), row.error ? "ERROR " + row.error : "");
  }
  await Promise.all([0, 1].map(async () => {
    for (let job = queue.shift(); job && !limited; job = queue.shift()) await one(job);
  }));
  if (limited) console.log("Stopped: the provider reported a limit.");
  process.exit(0);
}
main().catch(e => { console.error(String(e)); process.exit(1); });
