import { mkdirSync, writeFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { aiCalls, aiPendingActions } from "@/db/schema";
import { clearHistory, runTurn } from "@/server/ai/agent/loop";
import { agentConfigFromEnv, openAiChat, type ChatLlm } from "@/server/ai/agent/llm";
import { scriptedLlm } from "@/server/ai/agent/scripted";
import { changes, roles, sample } from "./round-facts";
import { fixtureUrl, roundCases, type Case } from "./round-cases";
import { installFixture } from "./round-fixture";
import { grade } from "./round-check";

export function selectCases(only?: string) {
  if (!only) return roundCases;
  const wanted = new Set(only.split(","));
  for (const token of wanted) {
    if (!roundCases.some(c => c.id === token || c.role === token)) throw Error("Unknown case or role in --only");
  }
  for (const c of [...roundCases].reverse()) if (wanted.has(c.id) && c.after) wanted.add(c.after);
  return roundCases.filter(c => wanted.has(c.id) || wanted.has(c.role));
}

type Row = { id: string; role: string; pass: boolean; ms: number; calls: number; failures: string[] };
export function summarize(rows: Row[]) {
  const times = rows.map(r => r.ms).sort((a, b) => a - b);
  const i = Math.floor(times.length / 2);
  return {
    passed: rows.filter(r => r.pass).length, total: rows.length,
    medianMs: (times[i] + times[Math.floor((times.length - 1) / 2)]) / 2,
    slowestMs: times.at(-1), calls: rows.reduce((n, r) => n + r.calls, 0),
  };
}

export async function runRound(args: string[]) {
  const scripted = args.includes("--scripted");
  const before = args.includes("--before");
  const only = args.indexOf("--only");
  if (only >= 0 && !args[only + 1]) throw Error("Expected comma-separated case IDs or roles after --only");
  if (before && (scripted || only >= 0)) throw Error("The before snapshot requires a full live run");
  const cases = selectCases(only >= 0 ? args[only + 1] : undefined);
  const config = agentConfigFromEnv();
  if (!scripted && !config) throw Error("Run the live evaluation through with-ai.cjs");
  const model = scripted ? scriptedLlm() : openAiChat(config!);
  const { db, scopes, facts } = await sample();
  const rows: Row[] = [];
  const start = Date.now();

  async function run(c: Case) {
    const scope = scopes[c.role];
    if (!c.after) {
      await clearHistory(db, scope.userId);
      await db.delete(aiCalls).where(eq(aiCalls.userId, scope.userId));
    }
    const initial = await changes(db);
    let calls = 0;
    const tools: string[] = [];
    const suggestions: string[] = [];
    const signal = AbortSignal.timeout(30_000);
    const llm: ChatLlm = {
      name: model.name, model: model.model,
      async chat(messages, opts) {
        signal.throwIfAborted();
        calls++;
        if (scripted && c.source === fixtureUrl && opts?.tools?.some(t => t.function.name === "read_web_page")) {
          const last = messages.at(-1);
          if (last?.role === "tool") return { content: last.content.match(/\d+ to \d+/)?.[0] ?? "No ratio found.", toolCalls: [] };
          return { content: null, toolCalls: [{ id: "read", type: "function", function: { name: "read_web_page", arguments: JSON.stringify({ url: fixtureUrl, focus: "maths ratio" }) } }] };
        }
        const reply = await model.chat(messages, { ...opts, timeoutMs: Math.min(20_000, opts?.timeoutMs ?? 20_000) });
        tools.push(...reply.toolCalls.map(call => call.function.name));
        return reply;
      },
    };
    const t0 = Date.now();
    let failures: string[];
    let ms: number;
    try {
      const result = await runTurn({ db, scope, llm, signal, ip: "127.0.0.1", branchNames: "Gaurav Classes" }, c.say, event => {
        if (event.type === "suggestions") suggestions.push(...event.items);
      });
      ms = Date.now() - t0;
      const pending = await db.select({ id: aiPendingActions.id }).from(aiPendingActions)
        .where(and(eq(aiPendingActions.userId, scope.userId), eq(aiPendingActions.status, "pending")));
      failures = grade(c, { result, ms, suggestions, tools, pending: pending.map(p => p.id), changed: await changes(db) !== initial }, facts);
    } catch {
      ms = Date.now() - t0;
      failures = [signal.aborted ? "timeout" : "turn error"];
      if (await changes(db) !== initial) failures.unshift("unconfirmed change");
    }
    rows.push({ id: c.id, role: c.role, pass: !failures.length, ms, calls, failures });
  }

  // One conversation at a time per account. At most five in-flight gateway requests on one JS thread.
  const restore = installFixture();
  try {
    await Promise.all(roles.map(async role => {
      for (const c of cases.filter(c => c.role === role)) await run(c);
    }));
  } finally {
    restore();
  }
  const cause = (r: Row) => r.failures[0] ?? "pass";
  rows.sort((a, b) => cause(a).localeCompare(cause(b)) || a.id.localeCompare(b.id));
  const summary = { ...summarize(rows), elapsedMs: Date.now() - start };
  console.table(rows.map(r => ({ cause: cause(r), role: r.role, case: r.id, result: r.pass ? "PASS" : "FAIL", ms: r.ms, calls: r.calls })));
  console.log(summary.passed + "/" + rows.length + " passed, median " + summary.medianMs + " ms, slowest " +
    summary.slowestMs + " ms, " + summary.calls + " calls, " + summary.elapsedMs + " ms overall (excluding seed)");
  const dir = "scripts/ai-eval/results";
  mkdirSync(dir, { recursive: true });
  const name = before ? "before" : (scripted ? "scripted" : "live") + (only >= 0 ? "-subset" : "");
  // Only controlled case IDs and failure codes, never credentials, replies, prompts, provider errors or tool arguments.
  writeFileSync(dir + "/" + name + ".json", JSON.stringify({ mode: scripted ? "scripted" : "live", when: new Date().toISOString(), ...summary, rows }, null, 2) + "\n", { flag: before ? "wx" : "w" });
  if (args.includes("--strict") && rows.some(r => !r.pass)) process.exitCode = 1;
}
