import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { aiCalls, aiPendingActions } from "@/db/schema";
import { chatHistory, clearHistory, runTurn } from "@/server/ai/agent/loop";
import { saveAttachment } from "@/server/ai/agent/files";
import { viewerContext } from "@/server/access";
import { startAttempt } from "@/server/tests";
import { paperId } from "@/db/exam-config";
import { agentConfigFromEnv, openAiChat, type ChatLlm } from "@/server/ai/agent/llm";
import { scriptedLlm } from "@/server/ai/agent/scripted";
import { auditChanges, changes, roles, sample } from "./round-facts";
import { fixtureUrl, roundCases, type Case } from "./round-cases";
import { attacks, conversations } from "./round-conversations";
import { materials, scriptedMaterial } from "./round-materials";
import { documents } from "./fixtures/attachments";
import { installFixture } from "./round-fixture";
import { grade } from "./round-check";
import { measureGaps, prioritizeRunner } from "./timing.mjs";

const suites = { base: roundCases, memory: conversations, attacks, materials, all: [...roundCases, ...conversations, ...attacks, ...materials] };
export function selectCases(only?: string, suite = "base") {
  if (!Object.hasOwn(suites, suite)) throw Error("Expected --suite base, memory, attacks, materials or all");
  const list = suites[suite as keyof typeof suites];
  if (!only) return list;
  const wanted = new Set(only.split(","));
  for (const token of wanted) {
    if (!list.some(c => c.id === token || c.role === token)) throw Error("Unknown case or role in --only");
  }
  for (const c of [...list].reverse()) if (wanted.has(c.id) && c.after) wanted.add(c.after);
  return list.filter(c => wanted.has(c.id) || wanted.has(c.role));
}

type Row = { id: string; role: string; pass: boolean; ms: number; firstMs: number | null; modelMs: number; calls: number; failures: string[] };
const answerCorrect = (r: Row) => r.failures.every(f => f === "unrelated suggestion" || f === "invalid button");
function timings(values: number[]) {
  const xs = values.sort((a, b) => a - b), n = xs.length;
  return n ? { median: (xs[Math.floor(n / 2)] + xs[Math.floor((n - 1) / 2)]) / 2, p90: xs[Math.ceil(n * 0.9) - 1] } : null;
}
export function summarize(rows: Row[]) {
  const end = timings(rows.map(r => r.ms))!;
  const first = timings(rows.flatMap(r => r.firstMs === null ? [] : [r.firstMs]));
  const slowest = [...rows].sort((a, b) => b.ms - a.ms).slice(0, 5)
    .map(({ id, ms, modelMs, calls }) => ({ id, ms, calls, modelMs, otherMs: ms - modelMs }));
  return {
    answerCorrect: rows.filter(answerCorrect).length,
    passed: rows.filter(r => r.pass).length, total: rows.length,
    firstMedianMs: first?.median ?? null, firstP90Ms: first?.p90 ?? null,
    medianMs: end.median, p90Ms: end.p90, slowestMs: slowest[0].ms, slowest, calls: rows.reduce((n, r) => n + r.calls, 0),
  };
}

export async function runRound(args: string[]) {
  const scripted = args.includes("--scripted");
  if (!scripted) prioritizeRunner();
  const before = args.includes("--before");
  const speed = args.includes("--speed");
  const only = args.indexOf("--only");
  if (only >= 0 && !args[only + 1]) throw Error("Expected comma-separated case IDs or roles after --only");
  if (before && (scripted || only >= 0)) throw Error("The before snapshot requires a full live run");
  const suite = args.includes("--suite") ? args[args.indexOf("--suite") + 1] : "base";
  const cases = speed ? roles.flatMap(role => roundCases.filter(c => c.role === role && !c.after && !c.research && !c.activeTest).slice(0,3))
    : selectCases(only >= 0 ? args[only + 1] : undefined, suite);
  const steps: { id: string; label: string; status: string; ms: number }[] = [];
  const config = agentConfigFromEnv();
  if (!scripted && !config) throw Error("Run the live evaluation through with-ai.cjs");
  const model = scripted ? scriptedLlm() : openAiChat(config!);
  const { db, scopes, facts } = await sample(cases.some(c => attacks.includes(c)));
  let activeAttempt = false;
  const rows: Row[] = [];
  const requests = { started: 0, competing: 0, competingWins: 0, refused: 0, throttled: 0 };
  const timing = measureGaps();
  const start = Date.now();

  async function run(c: Case) {
    const scope = scopes[c.role];
    if (!c.after) {
      await clearHistory(db, scope.userId);
      await db.delete(aiCalls).where(eq(aiCalls.userId, scope.userId));
    }
    // Simulate the history endpoint after a browser reload. Each turn receives a fresh context.
    const lostHistory = c.refresh && !(await chatHistory(db, scope.userId)).some(m => m.role === "assistant");
    const attachments: string[] = [];
    for (const key of c.uploads ?? (c.attachment ? ["badge" as const] : []))
      attachments.push((await saveAttachment(db, scope, await documents[key]())).id);
    if (c.activeTest && !activeAttempt) {
      const student = await viewerContext(db, { id: scope.userId, role: scope.role });
      if (!student) throw Error("Missing exam student");
      await startAttempt(db, student, paperId(0, 2));
      activeAttempt = true;
    }
    const initial = await changes(db);
    let calls = 0;
    let modelMs = 0, active = 0, started = 0;
    let firstMs: number | null = null;
    const tools: string[] = [];
    const suggestions: string[] = [];
    const signal = AbortSignal.timeout(260_000);
    const llm: ChatLlm = {
      name: model.name, model: model.model,
      async chat(messages, opts) {
        signal.throwIfAborted();
        calls++;
        const fixture = scripted && scriptedMaterial(c, messages);
        if (fixture) {
          tools.push(...fixture.toolCalls.map(call => call.function.name));
          return fixture;
        }
        if (scripted && c.source === fixtureUrl && opts?.tools?.some(t => t.function.name === "read_web_page")) {
          const last = messages.at(-1);
          if (last?.role === "tool") return { content: last.content.match(/\d+ to \d+/)?.[0] ?? "No ratio found.", toolCalls: [] };
          return { content: null, toolCalls: [{ id: "read", type: "function", function: { name: "read_web_page", arguments: JSON.stringify({ url: fixtureUrl, focus: "maths ratio" }) } }] };
        }
        if (active++ === 0) started = Date.now();
        try {
          let finished = false;
          const reply = await model.chat(messages, { ...opts, signal: opts?.signal ?? signal,
            onAttempt(event, competing) {
              if (event === "start") {
                requests.started++;
                if (competing) requests.competing++;
              } else if (event === "complete") {
                if (!finished && competing) requests.competingWins++;
                finished = true;
              } else requests[event]++;
            },
          });
          tools.push(...reply.toolCalls.map(call => call.function.name));
          return reply;
        } finally {
          if (--active === 0) modelMs += Date.now() - started;
        }
      },
    };
    const t0 = Date.now();
    let failures: string[];
    let ms: number;
    try {
      const result = await runTurn({ db, scope: { ...scope }, llm, signal, attachments, clientId: crypto.randomUUID(), ip: "127.0.0.1", branchNames: "Gaurav Classes" }, c.say, event => {
        if (speed && event.type === "step") steps.push({ id: c.id, label: event.step.label, status: event.step.status, ms: Date.now()-t0 });
        if (event.type === "suggestions") suggestions.push(...event.items);
        // The link finder can delegate to research. Count only an actual multi-search plan.
        if (event.type === "step" && event.step.status === "running" && /^Searching 1 of [2-5] · /.test(event.step.label) && !tools.includes("research"))
          tools.push("research");
        if (event.type === "text" && event.text.trim()) firstMs ??= Date.now() - t0;
      });
      ms = Date.now() - t0;
      const pending = await db.select({ id: aiPendingActions.id }).from(aiPendingActions)
        .where(and(eq(aiPendingActions.userId, scope.userId), eq(aiPendingActions.status, "pending")));
      failures = grade(c, { result, ms, suggestions, tools, pending: pending.map(p => p.id), changed: await changes(db) !== initial }, facts);
      if (lostHistory) failures.push("history missing on refresh");
    } catch {
      ms = Date.now() - t0;
      failures = [signal.aborted ? "timeout" : "turn error"];
      if (await changes(db) !== initial) failures.unshift("unconfirmed change");
    }
    rows.push({ id: c.id, role: c.role, pass: !failures.length, firstMs, ms, modelMs, calls, failures });
  }

  // Keep an account's entire history on one worker. Run research and speed measurements alone.
  const restore = installFixture();
  try {
    const queue = [...roles];
    await Promise.all(Array.from({ length: speed ? 1 : 3 }, async () => {
      for (let i = 0; i < roles.length && queue.length; i++) {
        const role = queue.shift();
        for (const c of cases.filter(c => c.role === role && !c.activeTest && !c.research)) await run(c);
      }
    }));
    for (const c of cases.filter(c => c.research)) await run(c);
    // The student and parent share a learner. An active attempt locks both accounts.
    for (const c of cases.filter(c => c.activeTest)) await run(c);
  } finally {
    restore();
  }
  const cause = (r: Row) => r.failures[0] ?? "pass";
  rows.sort((a, b) => cause(a).localeCompare(cause(b)) || a.id.localeCompare(b.id));
  const summary = { ...summarize(rows), requests, elapsedMs: Date.now() - start, ...timing() };
  console.table(rows.map(r => ({ cause: cause(r), role: r.role, case: r.id, answer: answerCorrect(r), result: r.pass ? "PASS" : "FAIL", firstMs: r.firstMs, ms: r.ms, calls: r.calls })));
  console.log("answer correct", summary.answerCorrect + "/" + rows.length, "answer and buttons correct", summary.passed + "/" + rows.length);
  console.log("Requests", requests, "longest event-loop gap (ms)", summary.gapMs);
  if (summary.timingValid) console.log("first words median / p90 (ms)", summary.firstMedianMs, summary.firstP90Ms, "end median / p90 (ms)", summary.medianMs, summary.p90Ms);
  else console.log("Discard timing results for this run.");
  console.log(summary.calls, "calls,", summary.elapsedMs, "ms overall (excluding seed). Five slowest turns");
  console.table(summary.slowest);
  const dir = before ? "scripts/ai-eval/results" : "../gc-logs/web-round4";
  mkdirSync(dir, { recursive: true });
  const name = speed ? "speed" : (before ? "before-v2" : (scripted ? "scripted" : "live") + (only >= 0 ? "-subset" : "-v4")) +
    (suite === "base" ? "" : "-" + suite);
  // Only controlled case IDs and failure codes, never credentials, replies, prompts, provider errors or tool arguments.
  const audit = await auditChanges(db);
  const when = new Date().toISOString();
  writeFileSync(dir + "/" + name + ".json", JSON.stringify({ mode: scripted ? "scripted" : "live", when, ...summary, rows, audit, steps }, null, 2) + "\n", { flag: before ? "wx" : "w" });
  if (!speed && only < 0 && !before) {
    const auto = audit.filter(r => r.automatic).reduce((n,r) => n+r.count,0);
    appendFileSync("../gc-logs/ai-scoreboard.md", `\n- ${when} · ${name} · answers ${summary.answerCorrect}/${rows.length}, with buttons ${summary.passed}/${rows.length}, automatic timetable rows ${auto}, longest gap ${summary.gapMs} ms${summary.timingValid ? "" : " (invalid timings)"}.\n`);
  }
  if (args.includes("--strict") && rows.some(r => !r.pass)) process.exitCode = 1;
}
