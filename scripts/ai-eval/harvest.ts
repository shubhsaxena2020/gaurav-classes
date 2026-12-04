/**
 * Draft eval cases from real use:   DATABASE_URL=<a LOCAL or staging database> npm run ai:harvest [-- --days 30]
 *
 * Reads ai_pending_actions the staff cancelled, messages they sent again straight after, and turns that ended in a
 * clarification question, and writes them to scripts/ai-eval/drafts/<date>.json as DRAFT cases for a person to label.
 * Nothing is labelled automatically: "expect" is left empty on purpose. The text is scrubbed first (phone numbers, e-mails and every
 * student name become tokens). A person reads each draft, writes the real expectation in cases.ts and deletes the draft.
 * Do not point this at the production database from a laptop: run it where the data already lives, or on a copy.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { and, asc, eq, gte } from "drizzle-orm";
import { getDb } from "../../src/db";
import { aiChatMessages, aiPendingActions, students, users } from "../../src/db/schema";
import { Pseudonymiser } from "../../src/server/ai/pseudonym";
import { similarity } from "../../src/server/ai/testgen/checks";

type Draft = { id: string; signal: "cancelled_preview" | "asked_again" | "clarification"; role: string; say: string; context: string; expect: null; label: null };

async function main() {
  const i = process.argv.indexOf("--days");
  const days = i >= 0 ? Number(process.argv[i + 1]) : 30;
  const since = new Date(Date.now() - days * 86_400_000);
  const db = await getDb();
  const names = (await db.select({ n: students.name }).from(students)).map((r) => r.n);
  const scrub = (t: string) => new Pseudonymiser(names).scrub(t).slice(0, 400);
  const roleOf = new Map((await db.select({ id: users.id, role: users.role }).from(users)).map((u) => [u.id, u.role as string]));
  const msgs = await db.select().from(aiChatMessages).where(gte(aiChatMessages.createdAt, since)).orderBy(asc(aiChatMessages.userId), asc(aiChatMessages.createdAt));
  const drafts: Draft[] = [];
  const add = (signal: Draft["signal"], userId: string, say: string, context: string) => drafts.push({ id: `draft-${String(drafts.length + 1).padStart(3, "0")}`, signal, role: roleOf.get(userId) ?? "unknown", say: scrub(say), context: scrub(context), expect: null, label: null });

  // asked again: the same person sent a similar message within 3 minutes, which usually means the first answer missed
  const users_ = msgs.filter((m) => m.role === "user");
  for (let k = 1; k < users_.length; k++) {
    const a = users_[k - 1];
    const b = users_[k];
    if (a.userId === b.userId && b.createdAt.getTime() - a.createdAt.getTime() < 180_000 && similarity(a.content, b.content) > 0.5) add("asked_again", a.userId, a.content, `sent again as: ${b.content}`);
  }
  // clarification: an assistant turn that showed a choices card
  msgs.forEach((m, k) => {
    if (m.role === "assistant" && (m.cards as { type?: string }[]).some((c) => c.type === "choices")) {
      const prev = [...msgs.slice(0, k)].reverse().find((x) => x.userId === m.userId && x.role === "user");
      if (prev) add("clarification", m.userId, prev.content, `the assistant asked: ${m.content}`);
    }
  });
  // cancelled previews: the person looked at the card and pressed Cancel
  const cancelled = await db.select().from(aiPendingActions).where(and(eq(aiPendingActions.status, "cancelled"), gte(aiPendingActions.createdAt, since)));
  for (const c of cancelled) {
    const prev = [...msgs].reverse().find((x) => x.userId === c.userId && x.role === "user" && x.createdAt <= c.createdAt);
    if (prev) add("cancelled_preview", c.userId, prev.content, `preview of ${c.tool} was cancelled`);
  }
  mkdirSync("scripts/ai-eval/drafts", { recursive: true });
  const file = `scripts/ai-eval/drafts/${new Date().toISOString().slice(0, 10)}.json`;
  writeFileSync(file, JSON.stringify(drafts, null, 2) + "\n");
  console.log(`${drafts.length} draft case(s) written to ${file}. Label them by hand; nothing is auto-labelled.`);
  process.exit(0);
}
main().catch((e) => {
  console.error("harvest failed:", (e as Error).message);
  process.exit(1);
});
