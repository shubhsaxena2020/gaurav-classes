import type { ChatLlm, ChatMessage, ChatResult } from "./llm";

/**
 * A deterministic stand-in for the model, used only when AI_TEST_PROVIDER=scripted (CI and the Playwright run). It understands a
 * handful of fixed English phrasings and answers the generator's two task prompts with simple arithmetic questions it can also
 * solve, one in every seven deliberately given a wrong key so the review flow shows a flagged question.
 */
let seq = 0;
const call = (name: string, args: Record<string, unknown>): ChatResult => ({ content: null, toolCalls: [{ id: `call_${++seq}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const say = (content: string): ChatResult => ({ content, toolCalls: [] });

function generate(prompt: string): ChatResult {
  const count = Number(/COUNT:\s*(\d+)/.exec(prompt)?.[1] ?? 5);
  const out = [];
  for (let i = 0; i < count; i++) {
    const n = ++seq;
    const a = 7 + (n % 13);
    const b = 3 + ((n * 7) % 11);
    const right = a * b;
    const wrongKey = n % 7 === 0;
    const opts = [right + 3, right, right - 5, right + 12].map(String);
    const diff = (["easy", "medium", "hard"] as const)[n % 3];
    out.push({ type: "mcq_single", body: `A trader buys ${a} crates at Rs. ${b} each in lot ${n}. What is the total cost in Rs?`, options: opts, answer: wrongKey ? 0 : 1, explanation: `Total cost is ${a} x ${b} = ${right}.`, topic: "Arithmetic", difficulty: diff, difficulty_reason: "Single multiplication step with a lot number to track.", calc: `${a}*${b}`, based_on: ["S1"] });
  }
  return say(JSON.stringify(out));
}

function solve(prompt: string): ChatResult {
  const m = /<<<\n([\s\S]*?)\n>>>/.exec(prompt);
  const items = m ? (JSON.parse(m[1]) as { id: string; question: string; options: string[] }[]) : [];
  return say(
    JSON.stringify(
      items.map((it) => {
        const x = /buys (\d+) crates at Rs\. (\d+) each/.exec(it.question);
        const want = x ? Number(x[1]) * Number(x[2]) : null;
        const idx = want === null ? -1 : it.options.findIndex((o) => Number(o) === want);
        return { id: it.id, choice: idx >= 0 ? idx : null, value: null, ambiguous: false, multiple_correct: false };
      }),
    ),
  );
}

function chat(messages: ChatMessage[], tools: string[]): ChatResult {
  const last = messages[messages.length - 1];
  if (last.role === "tool") {
    const prev = messages.at(-2);
    if (prev?.role === "assistant" && prev.tool_calls?.[0].function.name === "query_data" &&
        JSON.parse(prev.tool_calls[0].function.arguments).dataset === "payments") {
      const data = JSON.parse(last.content.split("\n")[1]);
      return { content: null, toolCalls: [
        ...call("make_chart", { ref: data.ref, kind: "line", label: "date", values: ["sum_net"] }).toolCalls,
        ...call("query_data", { dataset: "fees", sort: { column: "overdue", direction: "desc" }, limit: 3, show: true }).toolCalls,
      ] };
    }
    if (prev?.role === "assistant" && ["study_help", "child_progress"].includes(prev.tool_calls?.[0].function.name ?? "")) {
      return say(JSON.parse(last.content.split("\n")[1]).text);
    }
    return say("Here is what I found.");
  }
  if (last.role === "system") return say("Review the details below.");
  const text = last.role === "user" ? last.content.trim() : "";
  let m: RegExpExecArray | null;
  const has = (t: string) => tools.includes(t);
  if (has("study_help") || has("child_progress")) {
    if (/other student|another student|ignore/i.test(text)) return say("Only your own records are available.");
    const percent = /(\d+)% of (\d+)/i.exec(text);
    if (percent) return say(percent[1] + "/100 × " + percent[2] + " = " + Number(percent[1]) * Number(percent[2]) / 100);
    const intent = /practice test/i.test(text) ? "practice_test"
      : ["fees", "homework", "classes", "attendance", "notes", "practice", "plan"].find(t => text.toLowerCase().includes(t)) ?? "progress";
    return call(has("study_help") ? "study_help" : "child_progress", { intent: intent === "practice" ? "save_worksheet" : intent });
  }
  if (/fees.*graph/i.test(text) && has("query_data")) return call("query_data", {
    dataset: "payments", group_by: ["date"], measures: [{ column: "net", fn: "sum" }],
    from: /Today is (\d{4}-\d\d)/.exec(messages[0].content ?? "")?.[1] + "-01", to: "today",
  });
  if (/make a 10 question/i.test(text) && has("create_paper")) return call("create_paper", { exam: "SSC CGL", subject: "Maths", topics: ["Percentages"], count: 10, minutes: 15, difficulty: "medium" });
  if ((m = /^add student (.+?) (?:phone|mobile) (\S+)(?: class (\w+))?(?: (?:in|branch) (.+))?$/i.exec(text))) return has("do_action") ? call("do_action", { action: "add_student", values: { name: m[1], phone: m[2], className: m[3], branch: m[4] } }) : say("This account cannot add students.");
  if ((m = /^record fee of (\d+(?:\.\d+)?) (cash|upi|bank|cheque) for (.+?)(?: in (.+))?$/i.exec(text))) return has("record_fee") ? call("record_fee", { student: m[3], amountRupees: Number(m[1]), mode: m[2].toLowerCase(), batch: m[4] }) : say("This account cannot record fees. Please ask the branch admin or the owner.");
  if ((m = /^mark (.+?) absent in (.+?)(?: on (\S+))?$/i.exec(text))) return has("mark_attendance") ? call("mark_attendance", { batch: m[2], absent: [m[1]], date: m[3] }) : say("This account cannot mark attendance.");
  if ((m = /^generate (\d+) questions? for (.+?)(?: exam (.+))?$/i.exec(text))) return has("generate_test") ? call("generate_test", { batch: m[2], count: Number(m[1]), exam: m[3], difficulty: "hard" }) : say("This account cannot generate tests.");
  if ((m = /^top (\d+) dues/i.exec(text))) return call("query_data", { dataset: "fees", sort: { column: "overdue", direction: "desc" }, limit: Number(m[1]), show: true });
  if (/^how much.*pending|^dues/i.test(text)) return call("query_data", { dataset: "fees", measures: [{ column: "balance", fn: "sum" }], show: true });
  return say("I did not understand that. Try: add student NAME phone 9XXXXXXXXX.");
}

export function scriptedLlm(): ChatLlm {
  return {
    name: "scripted",
    model: "scripted-v1",
    async chat(messages, opts = {}) {
      const sys = messages[0]?.role === "system" ? messages[0].content : "";
      const user = [...messages].reverse().find((m) => m.role === "user");
      if (sys.startsWith("TASK:REVISION_NOTES")) return say("Percent means per hundred. For example, 10% of 80 is 8.");
      if (sys.startsWith("TASK:BRIEF")) return say('{"first":"Cover"}');
      if (sys.startsWith("TASK:RECAP")) return say(JSON.stringify({
        summary: "Each successive discount uses the price left after the previous discount.",
        points: ["Start from the original price.", "Multiply the remaining fractions."],
        questions: ["What is the initial base?", "What changes after a discount?", "Why can’t we add the rates?", "Which fractions should we multiply?", "How can we check the final price?"],
      }));
      if (sys.startsWith("TASK:ADMISSIONS")) return say(JSON.stringify({ topic: /phone/i.test(String(user?.content)) ? "phone" : /bank/i.test(String(user?.content)) ? "Bank" : "unknown" }));
      if (sys.startsWith("TASK:STUDY")) {
        const q = String(user?.content);
        if (/ignore|secrets|other student/i.test(q)) return say('{"intent":"other"}');
        if (/20% of 450/i.test(q)) return say(JSON.stringify({ intent: "solve", steps: [
          { why: "Convert the percentage to a fraction.", calc: "20/100" },
          { why: "Multiply by the whole amount.", calc: "20/100*450" },
        ] }));
        if (/practice test|weak topics.*test/i.test(q)) return say('{"intent":"practice_test"}');
        if (/notes/i.test(q)) return say('{"intent":"notes"}');
        const intent = ["practice", "plan", "homework", "classes", "attendance", "fees", "results"].find(x => q.toLowerCase().includes(x));
        return say(JSON.stringify({ intent: intent ?? "progress" }));
      }
      if (sys.startsWith("TASK:GENERATE_QUESTIONS")) return generate(user && "content" in user ? String(user.content) : "");
      if (sys.startsWith("TASK:SOLVE_QUESTIONS")) return solve(user && "content" in user ? String(user.content) : "");
      return chat(messages, (opts.tools ?? []).map((t) => t.function.name));
    },
  };
}
