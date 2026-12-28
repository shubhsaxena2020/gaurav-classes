import { it, expect } from "vitest";
import { createTestDb } from "@/db";
import { eq } from "drizzle-orm";
import { aiChatMessages, aiPendingActions } from "@/db/schema";
import { DEMO_IDS as ids } from "@/db/seed";
import { makeScope } from "@/server/scope";
import { chatThread } from "@/server/ai/agent/chat-thread";
import { changeConversation, conversations, readConversation } from "@/server/ai/agent/chat-history";
import { ensureAssistantRev } from "@/server/ai/agent/lifecycle";
import { recall, recentMessages } from "@/server/ai/agent/memory";
import { createPending } from "@/server/ai/agent/pending";
import { acquire, currentTurn, trackTurn } from "@/server/ai/agent/turn-state";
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

it("renames a legacy chat and revokes unfinished work before removing its thread", async () => {
  const db = await createTestDb("multi");
  const scope = makeScope({ id: ids.owner, role: "super_admin", name: "Owner", branchIds: [ids.geeta] });
  const ctx = { db, scope };
  const userId = scope.userId;
  await ensureAssistantRev(db, userId);
  await db.insert(aiChatMessages).values({ userId, role: "user", content: "Old title", cards: [] });
  await changeConversation(ctx, "", "Last term");
  expect(await conversations(ctx)).toEqual([{ id: "", title: "Last term" }]);

  const thread = crypto.randomUUID();
  const ticket = { id: crypto.randomUUID(), userId, stop: new AbortController() };
  await chatThread.run(thread, () => currentTurn.run(ticket, async () => {
    await acquire(db, ticket, "New student", { type: "assistant_results", results: [], branches: scope.branchIds }, [], new Date());
    const preview = await createPending(db, scope, "do_action", {}, { title: "Add", lines: [] });
    await changeConversation(ctx, thread, null);
    const [row] = await db.select().from(aiPendingActions).where(eq(aiPendingActions.id, preview.actionId));
    expect(row.status).toBe("cancelled");
    await expect(trackTurn(db, "done")).rejects.toThrow(/stopped/);
    await expect(createPending(db, scope, "do_action", {}, { title: "Late", lines: [] })).rejects.toThrow(/stopped/);
    expect(await readConversation(ctx, thread)).toHaveLength(0);
    expect(await conversations(ctx)).toEqual([{ id: "", title: "Last term" }]);
  }));
}, 120000);

it("only offers permitted, distinct, current next steps", () => {
  expect(nextButtons("parent", [], ["Open Fees", "Open Unknown", "Open Students"])).toEqual([]);
  expect(nextButtons("super_admin", [], ["Open Students", "Graph it", "Graph it", "Make a PDF", "Open Fees"])).toEqual([
    { label: "Open Students", href: "/students" }, { label: "Graph it", href: "" }, { label: "Make a PDF", href: "" }]);
  expect(nextButtons("teacher", [{ type: "choices", question: "Which class?", options: ["A"] }], ["A"])).toEqual([]);
  expect(nextButtons("teacher", [{ type: "file", format: "pdf", name: "Register", title: "Register", bytes: 123, href: "/file" }], ["As Excel"]))
    .toEqual([{ label: "As Excel", href: "" }]);
  for (const path of ["/students/../system", "https://bad.invalid", "//bad.invalid", "/unknown", "/system/live"])
    expect(allowedPage("student", path)).toBe(false);
});
