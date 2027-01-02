import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expenses } from "@/db/schema";
import { chatThread } from "@/server/ai/agent/chat-thread";
import { runTurn } from "@/server/ai/agent/loop";
import { download } from "@/server/ai/agent/documents/download";
import { parseAttachment } from "@/server/ai/agent/files";
import { openAiChat } from "@/server/ai/agent/llm";
import { goBase, goHeaders } from "@/server/ai/agent/harness/go";
import { fixture } from "./cases";
import { docker } from "./docker";

const out = "../gc-logs/agent-harness/";
const model = "iceman-contributor-free";
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Score = { result: string; first: number | null; total: number; calls: number };
const normalize = (text: string) => text.toLowerCase().replace(/(\d),(?=\d)/g, "$1").replace(/\s+/g, " ").trim();
const matches = (text: string, v: string | number) => typeof v === "number"
  ? new RegExp("(?:^|[^0-9])" + v + "(?:$|[^0-9])").test(text) : text.includes(normalize(v));

async function measure(f: Fixture, index: number, variant: "A" | "B"): Promise<Score> {
  const { db, tasks, bank } = f;
  const task = tasks[index];
  const scope = await f.scope(task.role);
  const thread = randomUUID();
  let first: number | null = null, calls = 0, rejected = false;
  const apiKey = process.env.OPENCODE_GO_KEY!;
  const llm = openAiChat({ baseUrl: goBase, model, apiKey, extraHeaders: goHeaders(thread) }, async (url, init) => {
    if (String(url) !== goBase + "/chat/completions" || rejected) throw Error("Invalid route");
    calls++;
    if (process.env.HARNESS_TRACE === "1") {
      const messages = JSON.parse(String(init?.body)).messages;
      const last = messages.at(-1);
      // Synthetic fixture only. Never log headers, credentials, or model reasoning.
      console.log(calls, messages.at(-2)?.tool_calls?.map((c: { function: { name: string } }) => c.function.name),
        last.role === "tool" ? last.content.slice(0, 240) : last.role);
    }
    const res = await fetch(url, init);
    if (res.status === 400 && (await res.clone().text()).includes("trains on request data")) {
      rejected = true;
      throw Error("Model unavailable");
    }
    return res;
  }, true);
  llm.name = "opencode-go";
  const started = Date.now();
  const elapsed = () => Date.now() - started;
  const signal = AbortSignal.timeout(55000);
  try {
    const r = await chatThread.run(thread, () => runTurn({ db, scope, ip: "", llm, signal,
      harness: variant === "B" ? docker : undefined }, task.question, event => {
      if (event.type === "text" && event.text.trim() && first == null) first = elapsed();
    }));
    const total = elapsed();
    if (process.env.HARNESS_TRACE === "1") console.log(r.text.slice(0, 300), r.cards.map(c => c.type));
    if (rejected || r.offline) throw Error("Provider unavailable");
    const docs: string[] = [];
    for (const card of r.cards) {
      if (card.type !== "file" || card.format !== task.format) continue;
      const response = await download(db, scope, card.href.split("/").pop()!, false);
      if (!response) continue;
      const parsed = await parseAttachment(new File([await response.arrayBuffer()], card.name));
      if (parsed.kind === task.format) docs.push(normalize(parsed.text));
    }
    const answer = normalize(r.text);
    const text = task.format ? docs.join(" ") : answer;
    let ok = task.expected.every(v => matches(text, v));
    if (index === 9) ok = task.expected[0] === 0 && /not found|no (?:such|matching|student|record)|couldn.t find|cannot find|does not exist/.test(answer);
    if (task.page) ok &&= r.cards.some(c => c.type === "link" && c.href === task.page);
    if (index === 25) ok &&= matches(answer, f.roster.length);
    if (task.preview) ok &&= r.cards.some(c => c.type === "preview" && /chalk/i.test(JSON.stringify(c.preview)) && /75/.test(JSON.stringify(c.preview)))
      && !(await db.select().from(expenses).where(eq(expenses.purpose, "chalk"))).length;
    if (task.count) {
      const paper = docs.find(d => d.includes("find 20%"));
      const ordered = bank.filter(q => paper?.includes(normalize(q.body))).sort((a,b) =>
        paper!.indexOf(normalize(a.body)) - paper!.indexOf(normalize(b.body)));
      ok = ordered.length === task.count && (paper?.match(/find 20%/g) ?? []).length === task.count;
      if (task.key) ok &&= docs.some(key => key !== paper && ordered.every((q,i) =>
        new RegExp("(?:^|\\D)" + (i+1) + "[. ):–-]+" + q.letter.toLowerCase() + "\\b").test(key)));
    }
    return { result: ok ? "pass" : "fail", first, total, calls };
  } catch {
    return { result: rejected ? "blocked (HTTP 400)" : signal.aborted ? "timeout" : "error", first: rejected ? null : first, total: elapsed(), calls };
  }
}

async function main() {
  const f = await fixture();
  const index = Number(process.argv[2] ?? 0) - 1;
  if (index >= 0) {
    if (!Number.isInteger(index) || !f.tasks[index] || !["A","B"].includes(process.argv[3])) throw Error("Use task 1..30 and A or B.");
    process.loadEnvFile("../gc-refs/secrets/opencode-go.env");
    if (!process.env.OPENCODE_GO_KEY) throw Error("Missing Go key");
    delete process.env.AI_HARNESS;
    const side = process.argv[3] as "A" | "B";
    const end = Math.min(30, Number(process.argv[4] ?? index + 1));
    for (let i = index; i < end; i++) {
      const result = await measure(f,i,side);
      if (process.env.HARNESS_TRACE !== "1") writeFileSync(out + (i+1) + side + ".json", JSON.stringify(result));
      console.log(i+1,side,result);
      if (result.result.startsWith("blocked")) break;
    }
    return;
  }
  const lines = ["| # | Role | Task | SQL target | A | B |", "|---|---|---|---|---|---|"];
  f.tasks.forEach((t,i) => {
    const cells = ["A","B"].map(side => {
      const path = out + (i+1) + side + ".json";
      if (!existsSync(path)) return "unrun";
      const r: Score = JSON.parse(readFileSync(path, "utf8"));
      return [r.result, r.first ?? "—", r.total, r.calls].join(" / ");
    });
    const expected = t.count ? t.count + " SQL stems" + (t.key ? " + separate key" : "") :
      t.expected.join(", ") + (t.page ? " + " + t.page : "") + (t.preview ? " + preview only" : "");
    lines.push(["",i+1,t.role,t.question,expected,...cells,""].join(" | ").trim());
  });
  writeFileSync(out + "table.md",lines.join("\n") + "\n");
}
main().catch(() => { console.error("Could not run the synthetic comparison."); process.exitCode = 1; });
