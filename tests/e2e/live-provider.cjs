// Test-only preload for a local Next dev server. Never send provider requests out.
const fs = process.getBuiltinModule("node:fs");
const { randomBytes } = process.getBuiltinModule("node:crypto");
if (process.env.LIVE_E2E !== "1" || process.env.DATABASE_URL || process.env.POSTGRES_URL) {
  throw Error("Run only with LIVE_E2E=1 and the local demo database");
}
process.env.GOOGLE_CLIENT_ID = "local-test";
process.env.GOOGLE_CLIENT_SECRET = "local-test";
process.env.GOOGLE_TOKEN_KEY = process.env.LIVE_TEST_KEY ||= randomBytes(32).toString("base64");
process.env.LIVE_ORIGIN = "http://localhost:3397";
fs.mkdirSync(".private", { recursive: true });
process.env.WHATSAPP_TOKEN = "";
if (process.env.LIVE_EVENING === "1") Object.assign(process.env, {
  WHATSAPP_TOKEN: "local", WHATSAPP_PHONE_ID: "local", WHATSAPP_BUSINESS_ID: "local", WHATSAPP_TEMPLATE: "local", CRON_SECRET: "local-scheduler",
});
process.env.VAPID_PRIVATE_KEY = "";
const original = globalThis.fetch;
// Stand in only for model decisions. The real catalogue, confirmation transaction and queries still run.
if (process.env.LIVE_CHAT_E2E === "1") {
  process.env.AI_BASE_URL = "https://assistant.test/v1";
  process.env.AI_AGENT_MODEL = "local-teacher";
  process.env.AI_API_KEY = "local";
  process.env.AI_TEST_PROVIDER = "";
}
function localTurn(messages) {
  const last = messages.at(-1);
  if (last.role === "tool") return { content: "Check the details below." };
  const title = last.content.match(/Percentage [a-z]+/i)?.[0];
  const call = (name, args) => ({ content: null, tool_calls: [{ id: "live", type: "function", function: { name, arguments: JSON.stringify(args) } }] });
  if (/who missed/i.test(last.content)) return call("query_data", { dataset: "live_attendance", show: true,
    filters: [{ column: "subject", op: "is", value: title }, { column: "status", op: "is", value: "absent" }] });
  const time = new Date(Date.now() + 340 * 60000).toISOString();
  return call("do_action", { action: "live_class", values: /end the live class/i.test(last.content) ? { operation: "end", room: title } :
    { operation: "plan", batch: "Class 10 Morning", subject: title, date: time.slice(0, 10), time: time.slice(11, 16), provider: "youtube" } });
}
globalThis.fetch = async (input, init) => {
  const url = new URL(input.url || input);
  if (url.hostname === "assistant.test") {
    if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "local-teacher" }] });
    const { messages } = JSON.parse(init.body);
    if (/private-stream-marker|private-grant-marker|private-access-marker/.test(JSON.stringify(messages))) throw Error("Provider detail leaked");
    return Response.json({ choices: [{ message: localTurn(messages) }] });
  }
  if (!["oauth2.googleapis.com", "meet.googleapis.com", "graph.facebook.com", "www.googleapis.com"].includes(url.hostname)) return original(input, init);
  const state = fs.readFileSync(".private/yt-state", "utf8").trim();
  if (state === "expired" && url.hostname === "oauth2.googleapis.com")
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  if (state === "quota" && url.hostname === "www.googleapis.com")
    return Response.json({ error: { errors: [{ reason: "quotaExceeded" }] } }, { status: 403 });
  if (url.hostname === "oauth2.googleapis.com") return Response.json({
    access_token: "private-access-marker", refresh_token: "private-grant-marker",
    scope: "https://www.googleapis.com/auth/youtube.force-ssl https://www.googleapis.com/auth/meetings.space.created",
  });
  if (url.hostname === "meet.googleapis.com") return Response.json({ meetingUri: "https://meet.google.com/abc-defg-hij" });
  if (url.hostname === "graph.facebook.com") {
    if (process.env.LIVE_EVENING !== "1") throw Error("Messaging disabled");
    if (url.pathname.endsWith("/message_templates")) return Response.json({ data: [{ name: "local", language: "en",
      status: "APPROVED", components: [{ type: "BODY", text: "Class {{1}} at {{2}} open {{3}}" }] }] });
    if (url.pathname.endsWith("/messages")) {
      const { to, template } = JSON.parse(init.body);
      const fields = template.components[0].parameters.map(p => p.text);
      fs.appendFileSync(".private/yt-deliveries", JSON.stringify({ to, fields }) + "\n");
      if (state === "undeliverable") return Response.json({ error: { code: 131026, message: "Message undeliverable" } }, { status: 400 });
      return Response.json({ messaging_product: "whatsapp", messages: [{ id: "wamid.local" }] });
    }
    return Response.json({ id: "local", code_verification_status: "VERIFIED", status: "CONNECTED" });
  }
  if (init?.method === "DELETE") return new Response(null, { status: 204 });
  if (state === "offline") return new Response(null, { status: 503 });
  const broadcast = {
    id: "abc123def45", status: { privacyStatus: "unlisted", lifeCycleStatus: state },
    snippet: { title: "Local lesson", scheduledStartTime: new Date().toISOString() },
    contentDetails: { enableEmbed: true, boundStreamId: "local-stream" },
  };
  if (url.pathname.endsWith("/channels")) return Response.json({ items: [{ id: "local", status: { longUploadsStatus: "allowed" } }] });
  if (url.pathname.endsWith("/liveStreams")) return Response.json({ id: "local-stream", cdn: { ingestionInfo: { streamName: "private-stream-marker" } } });
  if (url.pathname.endsWith("/liveBroadcasts")) return Response.json(init?.method === "POST" ? broadcast : { items: [broadcast] });
  return Response.json({});
};
globalThis.liveProviderFixture = globalThis.fetch;
