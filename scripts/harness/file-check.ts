// Run: npx tsx scripts/harness/file-check.ts. Judges finished files with the product's own prompt: one call each to the spare,
// the reply saved and replayed afterwards. Stops at the first refusal; never retries.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { openAiChat } from "@/server/ai/agent/llm";
import { goBase, goHeaders } from "@/server/ai/agent/harness/go";
import { checkPrompt, outline, problems, readBack } from "@/server/ai/agent/documents/verify";

const logs = "../gc-logs/", out = logs + "agent-harness/round4/filecheck/";
const deck = "Create a beginner-friendly 10-slide teaching presentation on Ratio and Proportion as PowerPoint. Each slide must contain exactly one worked example.";
const cases: [string, string, string][] = [
  ["deck-2-slides", logs + "stress/s4/file-teacher-13-Ratio_and_Proportion_for_Beginners.pptx", deck],
  ["deck-10-slides", logs + "agent-harness/round4/measure/M4-0.pptx", deck],
  ["excel-event-plan", logs + "stress/s4/file-branch_admin-5-Kanpur_Scholarship_Test_Event_Plan_-_200_Students.xlsx", "Plan a low cost one day scholarship test event for 200 students in Kanpur: timetable, staff duties, budget sheet in Excel and a risk list. Mark every price that is only your estimate."],
  ["word-30-day-plan", logs + "stress/s4/file-teacher-12-30-Day_SSC_CGL_Morning_Weak_Topics_Study_Plan.docx", "Make a 30-day study plan for the SSC Morning batch's weakest topics as a Word file, with a task for every day."],
  ["paper-short", logs + "agent-harness/round4/third/B7-0.pdf", "Give me a reasoning paper of 30 questions for SSC Morning in two sections, 15 coding and decoding and 15 series, with solutions in a separate PDF."],
];
async function main() {
  mkdirSync(out, { recursive: true });
  process.loadEnvFile("../gc-refs/secrets/opencode-go.env");
  let calls = 0;
  const llm = openAiChat({ baseUrl: goBase, apiKey: process.env.OPENCODE_GO_KEY!, model: "gpt-6-luna", extraHeaders: goHeaders("file-check") }, async (url, init) => {
    calls++;
    const res = await fetch(url, init);
    if ([401, 402, 429].includes(res.status)) { console.log("stopped: HTTP " + res.status); process.exit(1); }
    if (!res.ok) console.log("HTTP " + res.status);
    return res;
  }, true);
  for (const [name, path, order] of cases) {
    const format = path.split(".").pop() as "pdf";
    const held = await readBack(new Uint8Array(readFileSync(path)), format);
    const saved = out + name + ".reply.json", from = Date.now();
    if (!existsSync(saved)) {
      const reply = await llm.chat([{ role: "system", content: checkPrompt }, { role: "user", content: "ORDER:\n" + order + "\n\nFINISHED FILE (" + format + "):\n" + outline(held) }], { maxTokens: 600, timeoutMs: 20_000 });
      writeFileSync(saved, JSON.stringify({ model: "gpt-6-luna", ms: Date.now() - from, order, content: reply.content }, null, 2));
    }
    const record = JSON.parse(readFileSync(saved, "utf8"));
    console.log(name, held.count + " " + held.unit, held.questions ?? "", record.ms + "ms", JSON.stringify(problems(record.content, held)));
  }
  console.log("requests: " + calls);
}
main().catch(e => { console.log(String(e)); process.exit(1); });
