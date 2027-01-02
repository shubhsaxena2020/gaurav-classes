// Preload only for the isolated assistant screen tests. Real tools, demo records and a local model stand-in.
if (process.env.ASSISTANT_UI_E2E !== "1" || process.env.DATABASE_URL || process.env.POSTGRES_URL)
  throw Error("Start with ASSISTANT_UI_E2E=1 and no database URL");
Object.assign(process.env, { AI_BASE_URL: "https://assistant.test/v1", AI_AGENT_MODEL: "screen-demo",
  AI_API_KEY: "local", AI_TEST_PROVIDER: "", WHATSAPP_TOKEN: "", VAPID_PRIVATE_KEY: "" });

// A long order: a paper written two questions at a time, slowly, so that the screen can be watched.
let written = 0, failures = 0;
const words = ["mango", "river", "ledger", "planet", "bicycle", "window", "engine", "garden", "bridge", "candle", "pillow", "rocket", "saddle", "tunnel"];
async function paper(system, last) {
  if (system.startsWith("TASK:SOLVE")) {
    const asked = JSON.parse(last.slice(last.indexOf("["), last.lastIndexOf("]") + 1));
    return { content: JSON.stringify(asked.map(q => ({ id: q.id, choice: 0, value: null, ambiguous: false, multiple_correct: false }))) };
  }
  await new Promise(resolve => setTimeout(resolve, Number(process.env.ASSISTANT_UI_PAPER_MS || 2500)));
  return { content: JSON.stringify([0, 1].map(() => {
    const i = written++;
    // Four words picked by the number, so no two questions read alike to the repeat check.
    const w = words[i % words.length], x = words[(i * 5 + 3) % words.length], y = words[Math.floor(i / words.length) % words.length];
    return { type: "mcq_single", body: `${w}${i} ${x}${i} ${y}${i} ${x}${y}${i}: add ${i} and ${w.length}`, options: [String(w.length + i), String(i), String(w.length), "0"],
      answer: 0, explanation: "Add the two numbers.", topic: "Counting", difficulty: "easy", difficulty_reason: "One step." };
  })) };
}

function answer(messages) {
  const last = messages.at(-1);
  const tool = (name, args) => ({ content: null, tool_calls: [{ id: "screen", type: "function", function: { name, arguments: JSON.stringify(args) } }] });
  if (last.role === "tool") return { content: "Review the details below." };
  const text = last.content;
  const count = /(\d+) question long paper/i.exec(text);
  if (count) {
    if (/failing/i.test(text)) failures = 20;
    const call = (id, name, args) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
    return { content: null, tool_calls: [call("parts", "order_parts", { parts: [{ part: "Write the " + count[1] + " question paper", done: false, questions: Number(count[1]) }] }),
      call("paper", "create_paper", { batch: "Class 10 Morning", subject: "Maths", count: Number(count[1]) })] };
  }
  if (/algebra paper/i.test(text)) return tool("make_file", { format: "pdf", title: "Algebra", blocks: [
    { type: "questions", bank: { batch: "Class 10 Morning", subject: "Maths", chapter: "Algebra", count: 3, minutes: 20 } }] });
  if (/welcome letter/i.test(text)) return tool("make_file", { title: "Welcome letter", formats: ["docx","pdf"],
    blocks: [{ type: "paragraph", text: "Welcome to the new class." }] });
  if (/open inbox/i.test(text)) return tool("open_page", { page: "inbox" });
  if (/show a report/i.test(text)) return tool("insights", { period: "today" });
  if (/list active students/i.test(text)) return tool("query_data", { dataset: "students", show: true });
  if (/add student/i.test(text)) return tool("do_action", { action: "add_student", values: { name: "Demo Applicant", phone: "9182736405" } });
  return { content: "Ready for your next question." };
}

const local = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input.url || input);
  if (url.hostname === "assistant.test") {
    if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "screen-demo" }] });
    const { messages } = JSON.parse(init.body);
    if (messages.at(-1).content?.includes("Ten second reply")) await new Promise(resolve => setTimeout(resolve, 10000));
    if (messages.at(-1).content?.includes("wait for stop")) await new Promise(resolve => setTimeout(resolve, 6000));
    const system = String(messages[0].content);
    if (/^TASK:(GENERATE|SOLVE)/.test(system)) {
      if (failures > 0) { failures--; return new Response("busy", { status: 503 }); }
      return Response.json({ choices: [{ message: await paper(system, messages.at(-1).content) }] });
    }
    return Response.json({ choices: [{ message: answer(messages) }] });
  }
  if (["graph.facebook.com", "www.googleapis.com", "oauth2.googleapis.com"].includes(url.hostname)) throw Error("Disabled in tests");
  return local(input, init);
};
