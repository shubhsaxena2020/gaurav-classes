// Repeat the same browser cases directly against the joined turn loop and fresh sample data.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { aiCalls } from "@/db/schema";
import { agentConfigFromEnv, openAiChat } from "@/server/ai/agent/llm";
import { clearHistory, runTurn } from "@/server/ai/agent/loop";
import { sample } from "./round-facts";
import { fifth } from "./screen-fifth.mjs";
import { measureGaps, prioritizeRunner } from "./timing.mjs";

prioritizeRunner();
const dir = "../gc-logs/web-round5/" + (process.argv.includes("--repeat") ? "repeat" : "joined") + "/screen/";
mkdirSync(dir, { recursive: true });

// A slow first byte can trigger a parallel fallback. Count both until the stream closes.
const queue: Array<() => void> = [];
let free = 3;
function release() {
  const wake = queue.shift();
  if (wake) wake();
  else free++;
}
const llm = openAiChat(agentConfigFromEnv()!, async (url, init) => {
  if (free) free--;
  else await new Promise<void>(resolve => queue.push(resolve));
  try {
    const r = await fetch(url, init);
    void r.clone().arrayBuffer().then(release, release);
    return r;
  } catch (e) { release(); throw e; }
});
async function main() {
  const { db, scopes } = await sample();
  const jobs = Object.entries(fifth).flatMap(([role, chats]) =>
    chats.map((chat, i) => ({role, chat, key:role+"-"+String(i+1).padStart(2,"0")})))
    .sort((a,b)=>a.key.slice(-2).localeCompare(b.key.slice(-2)));
  const roles = new Set<string>();
  async function worker() {
    for (let n=0; n<40; n++) {
      const i = jobs.findIndex(j => !roles.has(j.role));
      if (i<0) return;
      const [{ role, chat, key }] = jobs.splice(i,1);
      if (existsSync(dir+key+"-3.json")) continue;
      roles.add(role);
      const scope = scopes[role as keyof typeof scopes];
      await clearHistory(db, scope.userId);
      await db.delete(aiCalls).where(eq(aiCalls.userId, scope.userId));
      for (const [j,[question]] of chat.entries()) {
        const id = key+"-"+(j+1), start = Date.now(), end = measureGaps();
        const steps: string[] = [];
        const signal = AbortSignal.timeout(65000);
        const answer = await runTurn({db, scope, llm, signal, ip:"127.0.0.1", clientId:crypto.randomUUID()}, question,
          e => {if(e.type==="step" && e.step.status==="running") steps.push(e.step.label);})
          .then(r=>({text:r.text,cards:r.cards,status:200}))
          .catch(()=>({text:signal.aborted?"Timeout":"Turn error",cards:[],status:0}));
        const row={id,question,steps,...answer,ms:Date.now()-start,...end()};
        writeFileSync(dir+id+".json", JSON.stringify(row,null,2));
        console.log(id,row.ms,row.text.slice(0,55));
      }
      roles.delete(role);
    }
  }
  await Promise.all([worker(),worker(),worker()]);
}
void main();
