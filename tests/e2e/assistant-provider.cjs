// Preload only for the isolated assistant screen tests. Real tools, demo records and a local model stand-in.
if (process.env.ASSISTANT_UI_E2E !== "1" || process.env.DATABASE_URL || process.env.POSTGRES_URL)
  throw Error("Start with ASSISTANT_UI_E2E=1 and no database URL");
Object.assign(process.env, { AI_BASE_URL: "https://assistant.test/v1", AI_AGENT_MODEL: "screen-demo",
  AI_API_KEY: "local", AI_TEST_PROVIDER: "", WHATSAPP_TOKEN: "", VAPID_PRIVATE_KEY: "" });

function answer(messages) {
  const last = messages.at(-1);
  const tool = (name, args) => ({ content: null, tool_calls: [{ id: "screen", type: "function", function: { name, arguments: JSON.stringify(args) } }] });
  if (last.role === "tool") return { content: "Review the details below." };
  const text = last.content;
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
    return Response.json({ choices: [{ message: answer(messages) }] });
  }
  if (["graph.facebook.com", "www.googleapis.com", "oauth2.googleapis.com"].includes(url.hostname)) throw Error("Disabled in tests");
  return local(input, init);
};
