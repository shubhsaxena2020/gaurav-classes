import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, liveEvents as events } from "@/db/schema";
import { can } from "@/lib/permissions";
import { todayIST } from "@/lib/money";
import { workableBatchFilter } from "./access";
import { members } from "./live-members";
import { branchCond, type Scope } from "./scope";

export type LiveKind = "class_started" | "class_ended" | "class_planned" | "viewer_joined" | "order_placed" | "bill_paid";

/** Call with the transaction that owns the write. Only class events can be batch-visible. */
export async function emitLive(tx: DB, branchId: string, kind: LiveKind, room?: { batchId: string; id: string; title?: string }, viewer?: string) {
  const shared = kind.startsWith("class_") && room;
  const [batch] = room ? await tx.select({ name: batches.name }).from(batches).where(and(eq(batches.id, room.batchId), eq(batches.branchId, branchId))) : [];
  await tx.insert(events).values({ branchId, kind, audience: shared ? "batch" : "admins", payload: shared
    ? { classId: shared.id, batchId: shared.batchId, batch: batch?.name, title: shared.title }
    : { batch: batch?.name, name: viewer } });
}

export function liveBatchFilter(s: Scope) {
  if (s.role !== "student") return workableBatchFilter(s);
  return and(branchCond(s, batches.branchId), isNull(batches.deletedAt),
    sql`exists (select from students st join ${members(sql`${batches.id}`, sql`${todayIST()}::date`)} m on m.student_id=st.id and m.branch_id=st.branch_id
      where st.user_id=${s.userId} and st.active and st.deleted_at is null and st.branch_id=${batches.branchId})`);
}

export async function liveBatchIds(db: DB, s: Scope) {
  const rows = await db.select({ id: batches.id }).from(batches).where(liveBatchFilter(s));
  return rows.map(r => r.id);
}

/** Omitted cursor gives the latest page. A cursor, even zero, reads forwards. */
export async function liveFeed(db: DB, s: Scope, after?: number) {
  const admin = can(s.role, "live.view");
  const ids = admin ? [] : await liveBatchIds(db, s);
  if (!admin && !ids.length) return [];
  const audience = admin
    ? or(branchCond(s, events.branchId) ?? sql`true`, and(isNull(events.branchId), eq(events.kind, "notice_posted")))
    : and(branchCond(s, events.branchId), eq(events.audience, "batch"), inArray(sql`${events.payload}->>'batchId'`, ids));
  return db.select({ id: events.id, kind: events.kind, payload: events.payload, createdAt: events.createdAt })
    .from(events).where(and(audience, after === undefined ? undefined : gt(events.id, after)))
    .orderBy(after === undefined ? desc(events.id) : asc(events.id)).limit(after === undefined ? 12 : 60);
}
