"use server";

import { getDb } from "@/db";
import { getUser } from "@/lib/auth";
import { AuthzError } from "@/lib/action";
import { limitUser } from "@/lib/rate-limit";
import { saveProgress } from "@/server/content";

/** Called by the player every few seconds; students only. Returns nothing the client needs. */
export async function saveProgressAction(itemId: string, seconds: number, completed: boolean) {
  const u = await getUser();
  if (!u || u.role !== "student") throw new AuthzError();
  limitUser("student", u.id);
  await saveProgress(await getDb(), u.id, itemId, seconds, completed);
}
