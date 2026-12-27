import { it, expect } from "vitest";
import { createTestDb } from "@/db";
import { aiChatMessages } from "@/db/schema";
import { DEMO_IDS as ids } from "@/db/seed";
import { makeScope } from "@/server/scope";
import { chatThread } from "@/server/ai/agent/chat-thread";
import { changeConversation, conversations, readConversation } from "@/server/ai/agent/chat-history";
import { ensureAssistantRev } from "@/server/ai/agent/lifecycle";
import { recall, recentMessages } from "@/server/ai/agent/memory";
import { acquire } from "@/server/ai/agent/turn-state";
import { allowedPage, nextButtons } from "@/components/assistant-buttons";

it("keeps the visible chat, follow-up references and deletion within one account, child and thread", async () => {
  const db = await createTestDb("multi");
  const scope = makeScope({ id: ids.teacherMath, role: "teacher", name: "Teacher", branchIds: [ids.geeta] });
  const ctx = { db, scope };
  const userId = scope.userId;
  await ensureAssistantRev(db, userId);
  const a = crypto.randomUUID(), b = crypto.randomUUID();
  const meta = { type: "assistant_results" as const, results: [], branches: scope.branchIds };
  const id = crypto.randomUUID();
  await chatThread.run(a, async () => {
    await acquire(db, { id, userId, stop: new AbortController() }, "Attendance", meta, [], new Date());
    const messages = await recentMessages(db, userId);
    const answer = recall(messages, scope.branchIds).metadata();
    expect(answer.thread).toBe(a);
    await db.insert(aiChatMessages).values({ userId, role: "assistant", content: "Done", cards: [answer] });
  });
  await chatThread.run(b, async () => {
    expect(await recentMessages(db, userId)).toHaveLength(0);
    await expect(acquire(db, { id, userId, stop: new AbortController() }, "Attendance", meta, [], new Date())).rejects.toThrow();
  });
  await db.insert(aiChatMessages).values([
    { userId, role: "user", content: "Other conversation", cards: [{ ...meta, thread: b }] },
    { userId, role: "user", content: "Family", cards: [{ ...meta, thread: a, child: ids.student }] },
    { userId, role: "user", content: "Other branch", cards: [{ ...meta, thread: a, branches: [crypto.randomUUID()] }] },
  ]);
  expect(await conversations(ctx)).toHaveLength(2);
  expect(await readConversation(ctx, a)).toHaveLength(2);
  expect(await readConversation({ ...ctx, scope: { ...scope, userId: ids.owner } }, a)).toHaveLength(0);
  await changeConversation(ctx, a, "Class register");
  expect(await conversations(ctx)).toContainEqual({ id: a, title: "Class register" });
  await changeConversation(ctx, a, null);
  expect(await conversations(ctx)).toEqual([{ id: b, title: "Other conversation" }]);
  expect(await readConversation({ ...ctx, child: ids.student }, a)).toHaveLength(1);
}, 120000);

it("only offers permitted, distinct, current next steps", () => {
  expect(nextButtons("parent", [], ["Open Fees", "Invented", "Open Students"])).toEqual([]);
  expect(nextButtons("super_admin", [], ["Open Students", "Graph it", "Graph it", "Make a PDF", "Open Fees"])).toEqual([
    { label: "Open Students", href: "/students" }, { label: "Graph it", href: "" }, { label: "Make a PDF", href: "" }]);
  expect(nextButtons("teacher", [{ type: "choices", question: "Which class?", options: ["A"] }], ["Graph it"])).toEqual([]);
  for (const path of ["/students/../system", "https://bad.invalid", "//bad.invalid", "/unknown", "/system/live"])
    expect(allowedPage("student", path)).toBe(false);
});
