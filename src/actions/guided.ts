"use server";

import { cookies } from "next/headers";
import { getDb } from "@/db";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { CHILD_COOKIE } from "@/lib/family";
import { toActionError, type ActionState } from "@/lib/action";
import { limitUser } from "@/lib/rate-limit";
import { studyTurn, type StudyReply } from "@/server/ai/agent/study";
import { cancelPending, confirmPending } from "@/server/ai/agent/pending";
import { kickDrain } from "@/server/kick";

export async function askStudy(text: string): Promise<StudyReply> {
  try {
    const u = await requirePerm("study.use");
    limitUser("assistant", u.id);
    const child = (await cookies()).get(CHILD_COOKIE)?.value;
    return await studyTurn({ db: await getDb(), scope: scopeOf(u), ip: await clientIp() }, text, child);
  } catch (e) {
    return { text: "", warning: toActionError(e).error };
  }
}

export async function decideCard(id: string, cancel: boolean): Promise<ActionState> {
  try {
    const u = await requirePerm("account.manage");
    const db = await getDb();
    if (cancel) return await cancelPending(db, scopeOf(u), id) ? { ok: true, message: "Dismissed." } : { error: "This card is no longer available." };
    const outcome = await confirmPending(db, scopeOf(u), id, { ip: await clientIp() });
    if (!outcome.ok) return { error: outcome.error };
    if (outcome.result.kick) kickDrain();
    return { ok: true, message: outcome.result.message };
  } catch (e) {
    return toActionError(e);
  }
}
