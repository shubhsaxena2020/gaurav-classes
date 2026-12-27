"use server";

import { getDb } from "@/db";
import { requirePerm, scopeOf } from "@/lib/auth";
import { UserError } from "@/lib/errors";
import { assertAiSwitches } from "@/server/ai/agent/call";
import { agentConfigFromEnv, gatewayUp, scriptedAllowed } from "@/server/ai/agent/llm";

/** Check the same switches and cached gateway probe as a turn, without making a model call. */
export async function assistantStatus() {
  const user = await requirePerm("assistant.use");
  try {
    await assertAiSwitches(await getDb(), scopeOf(user), "assistant");
  } catch (error) {
    if (error instanceof UserError) return error.message;
    throw error;
  }
  if (scriptedAllowed()) return null;
  const config = agentConfigFromEnv();
  if (config && await gatewayUp(config.baseUrl.replace(/\/+$/, ""), config.apiKey, fetch, Date.now(), config.extraHeaders)) return null;
  return "AI is offline right now. Your message will stay here.";
}
