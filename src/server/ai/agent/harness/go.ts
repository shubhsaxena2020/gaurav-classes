import { createHash } from "node:crypto";
import { UserError } from "@/lib/errors";
import { openAiChat } from "../llm";
import { chatThread } from "../chat-thread";

export const goBase = "https://opencode.ai/inference/go/openai/v1";
export const goHeaders = (session: string) => ({
  "User-Agent": "gaurav-classes-agent/1.0", "x-opencode-session": session,
});

// The free training model is restricted to the synthetic fixture runner.
export async function centreModel(userId: string) {
  const model = process.env.AI_HARNESS_MODEL;
  const apiKey = process.env.OPENCODE_GO_KEY;
  if (!model || !apiKey || model === "iceman-contributor-free")
    throw new UserError("Configure a non-training OpenCode Go model for centre data.");
  const session = createHash("sha256").update(userId + "/" + (chatThread.getStore() ?? "")).digest("hex");
  const extraHeaders = goHeaders(session);
  const response = await fetch("https://opencode.ai/inference/go/v1/models", {
    headers: { ...extraHeaders, Authorization: "Bearer " + apiKey },
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(6000),
  });
  type Model = { id: string; go?: { training?: boolean } };
  if (!response.ok || !(await response.json()).data?.some((m: Model) => m.id === model && m.go?.training === false))
    throw new UserError("The model's no-training status could not be verified.");
  return { ...openAiChat({ model, apiKey, baseUrl: goBase, extraHeaders }, fetch, true), name: "opencode-go" };
}
