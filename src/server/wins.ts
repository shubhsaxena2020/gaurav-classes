import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { branches, wins } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { noNul } from "@/lib/utils";
import { isUuid } from "./access";
import { afterCursor, decodeCursor, finishPage, type Page } from "./paging";
import { assertBranch, branchCond, type Scope } from "./scope";

export type WinInput = { branchId: string | null; studentName: string; showName: boolean; exam: string; result: string; showPublic: boolean };
export type Win = { id: string; branchName: string; /** What the family sees: the real name only with consent, otherwise "A student". */ shownName: string; studentName: string; showName: boolean; showPublic: boolean; exam: string; result: string; createdAt: Date };

const isAdmin = (s: Scope) => s.role === "super_admin" || s.role === "branch_admin";
const toWin = (r: { w: typeof wins.$inferSelect; branchName: string | null }): Win => ({ id: r.w.id, branchName: r.branchName ?? "All branches", shownName: r.w.showName ? r.w.studentName : "A student", studentName: r.w.studentName, showName: r.w.showName, showPublic: r.w.showPublic, exam: r.w.exam, result: r.w.result, createdAt: r.w.createdAt });

/** An admin posts an achievement. The name is shown to others only if `showName` (the family's consent) is set. A win for every branch is the owner's to post. */
export async function postWin(db: DB, scope: Scope, input: WinInput, ip = "") {
  if (!isAdmin(scope)) throw new AuthzError();
  const studentName = noNul(input.studentName).trim();
  const exam = noNul(input.exam).trim();
  const result = noNul(input.result).trim();
  if (studentName.length < 2 || studentName.length > 80) throw new UserError("Enter the student's name.");
  if (exam.length < 2 || exam.length > 80) throw new UserError("Enter the exam, for example JEE Main 2026.");
  if (result.length < 1 || result.length > 80) throw new UserError("Enter the rank or score, for example AIR 412.");
  let branchId: string | null = null;
  if (input.branchId) {
    if (!isUuid(input.branchId)) throw new UserError("Pick a branch.");
    assertBranch(scope, input.branchId);
    branchId = input.branchId;
  } else if (scope.role !== "super_admin") throw new UserError("Pick a branch.");
  const [row] = await db.insert(wins).values({ branchId, studentName, showName: input.showName, exam, result, showPublic: input.showPublic && input.showName, createdBy: scope.userId, createdByName: scope.userName }).returning({ id: wins.id });
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId, action: "win.post", entity: "win", entityId: row.id, details: { showName: input.showName, showPublic: input.showPublic && input.showName }, ip });
  return row;
}

export async function removeWin(db: DB, scope: Scope, id: string, ip = "") {
  if (!isAdmin(scope)) throw new AuthzError();
  if (!isUuid(id)) throw new UserError("Win not found.");
  const [w] = await db.select().from(wins).where(and(eq(wins.id, id), isNull(wins.deletedAt)));
  if (!w) throw new UserError("Win not found.");
  if (w.branchId ? !scope.all && !scope.branchIds.includes(w.branchId) : scope.role !== "super_admin") throw new AuthzError();
  await db.update(wins).set({ deletedAt: new Date() }).where(eq(wins.id, id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: w.branchId, action: "win.remove", entity: "win", entityId: id, ip });
}

async function page(db: DB, where: ReturnType<typeof and>, cursor: string | null | undefined, size: number): Promise<Page<Win>> {
  const n = Math.max(1, Math.min(50, size));
  const rows = await db
    .select({ w: wins, branchName: branches.name })
    .from(wins)
    .leftJoin(branches, eq(branches.id, wins.branchId))
    .where(and(isNull(wins.deletedAt), where, afterCursor([sql`${wins.createdAt}`, sql`${wins.id}`], decodeCursor(cursor, 2), "desc", ["timestamptz", "uuid"])))
    .orderBy(desc(wins.createdAt), desc(wins.id))
    .limit(n + 1);
  const p = finishPage(rows, n, (r) => [r.w.createdAt.toISOString(), r.w.id]);
  return { ...p, rows: p.rows.map(toWin) };
}

/** Staff: wins of their branches and of the whole centre, with the real names (they are staff). */
export const staffWins = (db: DB, scope: Scope, cursor?: string | null, size = 20) => page(db, scope.all ? undefined : or(isNull(wins.branchId), branchCond(scope, wins.branchId)), cursor, size);
/** A student or parent: wins of their branch and of the whole centre; names only with consent. */
export async function familyWins(db: DB, branchId: string, cursor?: string | null, size = 20): Promise<Page<Win>> {
  const p = await page(db, or(isNull(wins.branchId), eq(wins.branchId, branchId)), cursor, size);
  // The real name never leaves the server for a family login unless the family agreed to show it.
  return { ...p, rows: p.rows.map((w) => ({ ...w, studentName: w.shownName })) };
}
