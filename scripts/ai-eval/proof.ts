import { mkdirSync, writeFileSync } from "node:fs";
import { runTurn, clearHistory } from "@/server/ai/agent/loop";
import { agentConfigFromEnv, openAiChat, type ChatLlm } from "@/server/ai/agent/llm";
import { sample } from "./round-facts";

const questions = [
  "compare SSC CGL and UPSSSC PET syllabus",
  "current affairs of this week for bank exams, 10 points",
  "topic wise weightage in SSC CGL maths last 3 years",
  "UP Police SI 2026 vacancies and last date",
  "make a one page handout on percentage tricks with 10 practice questions",
  "which NDA exam dates are announced for 2027",
];

async function main() {
  const dir = "../gc-logs/web-round4/";
  mkdirSync(dir, { recursive: true });
  const model = openAiChat(agentConfigFromEnv()!);
  const { db, scopes: { owner: scope } } = await sample();
  for (const n of process.argv.slice(2).map(Number)) {
    const question = questions[n-1];
    await clearHistory(db, scope.userId);
    const evidence = new Set<string>();
    const progress: { ms:number; label:string; status:string; detail?: string }[] = [];
    const llm: ChatLlm = { name: model.name, model: model.model, chat(messages, opts) {
      for (const m of messages) if (m.role === "tool" && /passages|excerpts|unavailable/.test(m.content)) evidence.add(m.content);
      return model.chat(messages, opts);
    } };
    const start = Date.now();
    const signal = AbortSignal.timeout(48000);
    const result = await runTurn({ db, scope, llm, signal, ip: "127.0.0.1", clientId: crypto.randomUUID() }, question,
      e => { if (e.type === "step") progress.push({ ...e.step, ms: Date.now() - start }); })
      .catch(() => ({ text: signal.aborted ? "Timed out" : "Turn failed", cards: [] }));
    const ms = Date.now() - start;
    const pages = result.cards.flatMap(c => c.type === "sources" ? c.items : []);
    const read = progress.filter(p=>p.status==="done" && p.label.startsWith("Reading ") && p.detail).map(p=>p.detail);
    writeFileSync(dir + n + ".json", JSON.stringify({ question, ms, answer: result.text, pages, read, progress, evidence: [...evidence],
      files: result.cards.filter(c => c.type === "file") }, null, 2));
    console.log(n, ms, pages.length, result.text.slice(0,100));
  }
}
void main();
