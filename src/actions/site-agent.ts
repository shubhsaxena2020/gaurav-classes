"use server";

import { cookies } from "next/headers";
import { getDb } from "@/db";
import { clientIp } from "@/lib/auth";
import { toActionError } from "@/lib/action";
import { enforceLimit } from "@/lib/rate-limit";
import { isUuid } from "@/server/access";
import { answerVisitor, confirmVisitor, previewVisitor } from "@/server/ai/agent/admission";
import type { PendingCard } from "@/server/ai/agent/pending";

export type SiteReply = { text?: string; error?: string; course?: string; offline?: boolean; card?: PendingCard; sent?: boolean };
export async function siteAction(action: "ask" | "review" | "confirm", value: unknown): Promise<SiteReply> {
  try {
    const ip = await clientIp();
    enforceLimit("site-agent:" + ip, 20, 60000, "questions");
    const jar = await cookies();
    const existing = jar.get("gc_visitor")?.value;
    const visitor = isUuid(existing) ? existing : crypto.randomUUID();
    if (!existing || visitor !== existing) jar.set("gc_visitor", visitor, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict", maxAge: 3600, path: "/" });
    const db = await getDb();
    if (action === "ask" && typeof value === "string") return await answerVisitor(db, visitor, value);
    enforceLimit("site-request:" + ip, 10, 600000, "admission actions");
    if (action === "review") return { card: await previewVisitor(db, visitor, value) };
    if (action !== "confirm" || !isUuid(value)) return { error: "Check the request and try again." };
    await confirmVisitor(db, visitor, value, ip);
    return { text: "Thank you. The centre has your request for review.", sent: true };
  } catch (e) {
    const state = toActionError(e);
    return { error: state.fieldErrors ? "Check the name, mobile number and course." : state.error };
  }
}
