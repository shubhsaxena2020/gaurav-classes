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
process.env.VAPID_PRIVATE_KEY = "";
const original = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input.url || input);
  if (url.hostname === "oauth2.googleapis.com") return Response.json({
    access_token: "local", refresh_token: "local",
    scope: "https://www.googleapis.com/auth/youtube.force-ssl https://www.googleapis.com/auth/meetings.space.created",
  });
  if (url.hostname === "meet.googleapis.com") return Response.json({ meetingUri: "https://meet.google.com/abc-defg-hij" });
  if (url.hostname === "graph.facebook.com") throw Error("Messaging disabled");
  if (url.hostname !== "www.googleapis.com") return original(input, init);
  const state = fs.readFileSync(".private/yt-state", "utf8").trim();
  if (state === "offline") return new Response(null, { status: 503 });
  const broadcast = {
    id: "abc123def45", status: { privacyStatus: "unlisted", lifeCycleStatus: state },
    snippet: { title: "Local lesson", scheduledStartTime: new Date().toISOString() },
    contentDetails: { enableEmbed: true, boundStreamId: "local-stream" },
  };
  if (url.pathname.endsWith("/liveStreams")) return Response.json({ id: "local-stream" });
  if (url.pathname.endsWith("/liveBroadcasts")) return Response.json(init?.method === "POST" ? broadcast : { items: [broadcast] });
  return Response.json({});
};
