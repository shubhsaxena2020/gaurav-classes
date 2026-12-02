import { and, eq, gte, inArray, lte, notInArray, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, timetableOccurrences, users } from "@/db/schema";
import { UserError } from "@/lib/errors";
import { addDays } from "@/lib/money";
import { daysBetween, dayLabel, ensureOccurrences, MAX_WINDOW_DAYS, OCCUPYING } from "./occurrences";
import { placementClashes, type Clash } from "./timetable";

/**
 * Helpers shared by closures (holiday calendar) and bulk changes. Both write one exception per affected class, grouped by closure_id / bulk_id,
 * and both are built from set-based statements: a few statements however many classes are affected, never a loop of per-class queries.
 */

export const chunk = <T>(xs: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};

/** `(a::t1, b::t2), ...` for use as `from (values ...) v(a, b)`. Types are our own literals, never user input. */
export const valuesRows = (rows: unknown[][], types: string[]) =>
  sql.join(
    rows.map((r) => sql`(${sql.join(r.map((v, i) => sql`${v}::${sql.raw(types[i])}`), sql`, `)})`),
    sql`, `,
  );

const uuids = (ids: string[]) => sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `);

/** Generates classes for every date in [from, to], in windows the generator accepts. */
export async function ensureRange(tx: DB, from: string, to: string, branchIds?: string[]) {
  let start = from;
  while (start <= to) {
    const end = daysBetween(start, to) > MAX_WINDOW_DAYS ? addDays(start, MAX_WINDOW_DAYS) : to;
    await ensureOccurrences(tx, { from: start, to: end, branchIds });
    start = addDays(end, 1);
  }
}

/** Which of these classes already have an attendance sheet (attached, or an older unattached sheet of the same batch and date). */
export async function withAttendance(tx: DB, ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const part of chunk(ids, 500)) {
    const res = await tx.execute<{ id: string }>(sql`
      select o.id from timetable_occurrences o
      where o.id in (${uuids(part)})
        and (exists (select 1 from attendance_sheets a where a.occurrence_id = o.id)
          or exists (select 1 from attendance_sheets a where a.occurrence_id is null and a.batch_id = o.batch_id and a.sheet_date = o.date))`);
    for (const r of rowsOf<{ id: string }>(res)) out.add(r.id);
  }
  return out;
}

export function rowsOf<T>(res: unknown): T[] {
  return (Array.isArray(res) ? res : ((res as { rows?: T[] }).rows ?? [])) as T[];
}

/** A class as it will stand after a change (or as it is restored to). `key` identifies it (the occurrence id). */
export type Placed = { key: string; date: string; branchId: string; batchId: string; batchName: string; teacherId: string | null; teacherName: string; room: string; startMin: number; endMin: number };

/**
 * The clash check for MANY classes at once, with exactly the rules of canPlace / weekly slots (placementClashes): batch, teacher at any branch, room within
 * the branch, touching times fine. `vacating` are the occurrences that leave their current place in this change (they no longer block anyone); the new
 * places are also checked against each other (`mutual`), except when restoring an undo: classes that were in those places together before the change
 * are not "newly" clashing, only a class that arrived meanwhile is. One query loads everything the batch of classes could collide with.
 * Returns the clash messages per key (a key with none is clean).
 */
export async function clashesFor(tx: DB, placed: Placed[], vacating: string[], opts: { mutual?: boolean; ensure?: boolean } = {}): Promise<Map<string, string[]>> {
  const mutual = opts.mutual ?? true;
  const out = new Map<string, string[]>();
  if (!placed.length) return out;
  const dates = placed.map((p) => p.date).sort();
  const from = dates[0];
  const to = dates[dates.length - 1];
  if (opts.ensure ?? true) await ensureRange(tx, from, to);
  const batchIds = [...new Set(placed.map((p) => p.batchId))];
  const teacherIds = [...new Set(placed.map((p) => p.teacherId).filter((t): t is string => !!t))];
  const branchIds = [...new Set(placed.map((p) => p.branchId))];
  const rooms = [...new Set(placed.map((p) => p.room.trim().toLowerCase()).filter(Boolean))];
  const vac = [...new Set(vacating)];
  const where = and(
    gte(timetableOccurrences.date, from),
    lte(timetableOccurrences.date, to),
    inArray(timetableOccurrences.status, [...OCCUPYING]),
    sql`(${timetableOccurrences.batchId} in (${uuids(batchIds)})
      ${teacherIds.length ? sql`or ${timetableOccurrences.teacherId} in (${uuids(teacherIds)})` : sql``}
      ${rooms.length ? sql`or (${timetableOccurrences.branchId} in (${uuids(branchIds)}) and lower(${timetableOccurrences.room}) in (${sql.join(rooms.map((r) => sql`${r}`), sql`, `)}))` : sql``})`,
  );
  const existing: (Placed & { id: string })[] = [];
  const rows = await tx
    .select({
      id: timetableOccurrences.id,
      date: timetableOccurrences.date,
      branchId: timetableOccurrences.branchId,
      batchId: timetableOccurrences.batchId,
      teacherId: timetableOccurrences.teacherId,
      room: timetableOccurrences.room,
      startMin: timetableOccurrences.startMin,
      endMin: timetableOccurrences.endMin,
      batchName: batches.name,
      teacherName: sql<string>`coalesce(${users.name}, '')`,
    })
    .from(timetableOccurrences)
    .innerJoin(batches, eq(batches.id, timetableOccurrences.batchId))
    .leftJoin(users, eq(users.id, timetableOccurrences.teacherId))
    .where(and(where, vac.length ? notInArray(timetableOccurrences.id, vac) : undefined));
  for (const r of rows) existing.push({ ...r, key: r.id });
  const byDate = new Map<string, (Placed & { id: string })[]>();
  for (const e of existing) byDate.set(e.date, [...(byDate.get(e.date) ?? []), e]);
  const newByDate = new Map<string, Placed[]>();
  for (const p of placed) newByDate.set(p.date, [...(newByDate.get(p.date) ?? []), p]);
  // dayLabel builds an Intl formatter each call: once per date, not once per pair of classes.
  const labels = new Map<string, string>();
  const label = (d: string) => labels.get(d) ?? (labels.set(d, dayLabel(d)), labels.get(d)!);
  for (const p of placed) {
    const msgs = new Set<string>();
    const add = (cs: Clash[]) => cs.forEach((c) => msgs.add(c.message));
    for (const e of byDate.get(p.date) ?? []) add(placementClashes(p, e, label(p.date)));
    for (const q of mutual ? (newByDate.get(p.date) ?? []) : []) if (q.key !== p.key) add(placementClashes(p, { ...q, id: q.key }, label(p.date)));
    if (msgs.size) out.set(p.key, [...msgs]);
  }
  return out;
}

/** Joins problems into one refusal message that stays readable for a long list. */
export function refuseWith(prefix: string, problems: string[]): never {
  const unique = [...new Set(problems)];
  const shown = unique.slice(0, 4).join(" ");
  throw new UserError(`${prefix} ${shown}${unique.length > 4 ? ` (and ${unique.length - 4} more problems)` : ""}`);
}
