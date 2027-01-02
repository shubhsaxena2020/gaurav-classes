"use server";

import { z } from "zod";
import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import { batches, timetableOccurrences as lessons } from "@/db/schema";
import { todayIST } from "@/lib/money";
import { AuthzError } from "@/lib/errors";
import { viewerContext, workableBatches } from "@/server/access";
import { assistantContext } from "@/server/ai/agent/request";
import { changeConversation, chatAccess, conversations, readConversation, type ChatAccess } from "@/server/ai/agent/chat-history";

const key = z.union([z.uuid(), z.literal("")]);

async function today({ db, scope, child }: ChatAccess) {
  const date = todayIST();
  const family = scope.role === "student" || scope.role === "parent";
  const student = family ? await viewerContext(db, { role: scope.role, id: scope.userId }, child) : null;
  const group = family ? await db.select({ id: batches.id, name: batches.name }).from(batches)
    .where(and(inArray(batches.id, student?.batchIds ?? []), inArray(batches.branchId, scope.branchIds),
      eq(batches.active, true), isNull(batches.deletedAt))).orderBy(asc(batches.name)) :
    (await workableBatches(db, scope)).filter(b => b.active);
  const classes = await db.select({ batchId: lessons.batchId, subject: lessons.subject }).from(lessons)
    .where(and(inArray(lessons.batchId, group.map(b => b.id)), eq(lessons.date, date), ne(lessons.status, "cancelled"),
      ne(lessons.status, "rescheduled"), scope.role === "teacher" ? eq(lessons.teacherId, scope.userId) : undefined))
    .orderBy(asc(lessons.startMin));
  const batch = group.find(b => b.id === classes[0]?.batchId)?.name ?? group[0]?.name;
  return { date, batch, count: classes.length, subject: classes[0]?.subject, batches: group.length };
}

export async function chatHome() {
  const ctx = await assistantContext().then(chatAccess).catch(error => {
    if (error instanceof AuthzError) return null;
    throw error;
  });
  if (!ctx) return null;
  const [chats, day] = await Promise.all([conversations(ctx), today(ctx)]);
  return { chats, day, child: ctx.child, messages: chats.length ? await readConversation(ctx, chats[0].id) : [] };
}

export async function openChat(id: string) {
  return readConversation(await chatAccess(await assistantContext()), key.parse(id));
}

export async function manageChat(id: string, title: string | null) {
  return changeConversation(await chatAccess(await assistantContext()), key.parse(id), z.string().trim().min(1).max(80).nullable().parse(title));
}
