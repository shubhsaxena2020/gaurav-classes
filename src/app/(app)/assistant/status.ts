"use server";

import { getDb } from "@/db";
import { requirePerm, scopeOf } from "@/lib/auth";
import { UserError } from "@/lib/errors";
import { assertAiSwitches } from "@/server/ai/agent/call";
import { centreModel } from "@/server/ai/agent/harness/go";
import { agentConfigFromEnv, chatAvailable, scriptedAllowed } from "@/server/ai/agent/llm";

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
  if (process.env.AI_HARNESS === "opencode") {
    if (!process.env.AI_HARNESS_SNAPSHOT) return "The assistant sandbox has not been configured.";
    try {
      await centreModel(user.id);
      return null;
    } catch (error) {
      return error instanceof UserError ? error.message : "The assistant could not reach OpenCode Go.";
    }
  }
  const config = agentConfigFromEnv();
  if (config && await chatAvailable(config)) return null;
  return "AI is offline right now. Your message will stay here.";
}
