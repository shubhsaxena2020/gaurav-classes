import { mkdirSync, writeFileSync } from "node:fs";
import { runTurn, clearHistory } from "@/server/ai/agent/loop";
import { agentConfigFromEnv, openAiChat, type ChatLlm } from "@/server/ai/agent/llm";
import { sample } from "./round-facts";
import { download } from "@/server/ai/agent/documents/download";
import { measureGaps, prioritizeRunner } from "./timing.mjs";

prioritizeRunner();

const questions = [
  "compare SSC CGL and UPSSSC PET syllabus",
  "current affairs of this week for bank exams, 10 points",
  "topic wise weightage in SSC CGL maths last 3 years",
  "UP Police SI 2026 vacancies and last date",
  "make a one page handout on percentage tricks with 10 practice questions",
  "which NDA exam dates are announced for 2027",
  "How many posts are there in the new SSC CGL notification?",
  "What was the last IBPS PO cut-off?",
  "What is the full form of SSC? Check on https://ssc.gov.in/ and give the link.",
  "When is the SSC CGL 2026 Tier I exam? Please check the official date notice.",
];

async function main() {
  const teacher = process.argv.includes("--teacher");
  const dir = process.argv.includes("--sixth") ? "../gc-logs/web-round6/web11/" : teacher ? "../gc-logs/web-round5/teacher/" :
    process.argv.includes("--fifth") ? "../gc-logs/web-round5/research/" : "../gc-logs/web-round4/";
  mkdirSync(dir, { recursive: true });
  const model = openAiChat(agentConfigFromEnv()!);
  const { db, scopes } = await sample();
  const scope = teacher ? scopes.teacher : scopes.owner;
  const picks = process.argv.slice(2).filter(s => !s.startsWith("--")).map(Number);
  for (const n of (picks.length ? picks : [1,2,3,4,5,6])) {
    const question = questions[n-1];
    await clearHistory(db, scope.userId);
    const evidence = new Set<string>();
    const progress: { ms:number; label:string; status:string; detail?: string }[] = [];
    const llm: ChatLlm = { name: model.name, model: model.model, chat(messages, opts) {
      for (const m of messages) if (m.role === "tool" && /passages|excerpts|unavailable/.test(m.content)) evidence.add(m.content);
      return model.chat(messages, opts).then(reply => {
        for (const call of reply.toolCalls) if (call.function.name === "research") {
          progress.push({ ms:Date.now()-start, label:"Research plan received", status:"planned", detail:call.function.arguments });
        }
        return reply;
      });
    } };
    const timing = measureGaps();
    const start = Date.now();
    const signal = AbortSignal.timeout(65000);
    const ask = (message: string) => runTurn({ db, scope, llm, signal, ip: "127.0.0.1", clientId: crypto.randomUUID() }, message,
      e => { if (e.type === "step") progress.push({ ...e.step, ms: Date.now() - start }); })
      .catch(() => ({ text: signal.aborted ? "Timed out" : "Turn failed", cards: [] }));
    const first = await ask(question);
    const followUp = n === 3 && /tier\s*(?:1|I)\b/i.test(first.text) ? "Tier 1" :
      n === 6 && /national defence academy/i.test(first.text) ? "Yes, UPSC NDA" : undefined;
    const clarification = followUp && !first.cards.some(c=>c.type==="sources") && first.text.includes("?")
      ? { text: first.text, ms: Date.now()-start, followUp } : undefined;
    const result = clarification ? await ask(clarification.followUp) : first;
    const ms = Date.now() - start;
    const measured = timing();
    const pages = result.cards.flatMap(c => c.type === "sources" ? c.items : []);
    for (const c of result.cards) if (c.type === "file") {
      const file = await download(db, scope, c.href.split("/").at(-1)!, false);
      if (file) writeFileSync(dir + n + "." + c.format, Buffer.from(await file.arrayBuffer()));
    }
    const read = progress.filter(p=>p.status==="done" && p.label.startsWith("Reading ") && p.detail).map(p=>p.detail);
    writeFileSync(dir + n + ".json", JSON.stringify({ question, clarification, ms, ...measured, answer: result.text, pages, read, progress, evidence: [...evidence],
      files: result.cards.filter(c => c.type === "file") }, null, 2));
    console.log(n, ms, pages.length, result.text.slice(0,100));
  }
}
void main();
